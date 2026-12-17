/**
 * Record-level sync, PC + mobile one shop (v1.0.66) — bills sync as
 * separate records, so two devices can bill without overwriting each
 * other and no bill is ever lost.
 *
 * How it works (see the design note in the goal workspace):
 * - Ajay pairs the phone + PC once in the Master app; the server keeps
 *   one shop (members), one bill-number counter per series, and one
 *   record feed (sync_records). A bill is made locally first
 *   (offline-first — billing never waits on the net), then uploaded
 *   when the net is there; the other device downloads it on open and
 *   on the 5-minute tick.
 * - Bill numbers come from the server counter, reserved in small
 *   blocks while online, so finalizing a bill never waits on the
 *   network. When the reserve is empty and the net is down, the local
 *   number is used (rare; a collision then only duplicates a printed
 *   number — the bills themselves have different ids and no data is
 *   lost).
 * - An Invoice is self-contained (customer + shop + lines embedded),
 *   immutable after finalize except void/delete, so one record upload
 *   covers it. Customers/products/rates/loans do NOT sync in v1 — the
 *   other device shows the bill from its embedded data. Stock
 *   movements from a synced bill apply only when the product exists
 *   on that device.
 *
 * Same patterns as serverBackup.ts: injectable store + injectable
 * fetch for tests, never throws on the shopkeeper paths, Hindi-friendly
 * reason strings. The Worker side is the same Cloudflare Worker that
 * serves the license server — the base URL is already configured in
 * both builds, no new env vars, no admin token on the shopkeeper paths.
 */
import {
  localDay,
  localPrefsStore,
  type PrefsStore,
} from "./backup";
import {
  getLicenseAdminToken,
  getLicenseServerUrl,
} from "./licenseServer";
import { getDeviceId } from "./offlineActivation";
import { postings } from "../../functions/src/core/billing";
import {
  khataPaymentSchema,
  type Invoice,
  type KhataPayment,
  type Workspace,
} from "../../functions/src/core/model";

/** Bill numbers are reserved in blocks of 5; refill when 2 or fewer remain. */
export const RECORD_SYNC_RESERVE_BLOCK = 5;
export const RECORD_SYNC_RESERVE_LOW = 2;
/** Outbox cap: oldest queued records drop first (a later seed restore covers them). */
export const RECORD_SYNC_OUTBOX_MAX = 500;

export const RECORD_SYNC_SHOP_KEY = "aurum:recordsync:shop";
export const RECORD_SYNC_LAST_SEQ_KEY = "aurum:recordsync:lastseq";
export const RECORD_SYNC_RESERVE_KEY = "aurum:recordsync:reserve";
export const RECORD_SYNC_OUTBOX_KEY = "aurum:recordsync:outbox";
export const RECORD_SYNC_LAST_KEY = "aurum:recordsync:last";
export const RECORD_SYNC_REASON_KEY = "aurum:recordsync:reason";
export const RECORD_SYNC_SHOP_CHECK_KEY = "aurum:recordsync:shopcheck";

export const RECORD_SYNC_UPLOAD_TIMEOUT_MS = 30_000;
export const RECORD_SYNC_DOWNLOAD_TIMEOUT_MS = 15_000;
const RECORD_SYNC_RESERVE_TIMEOUT_MS = 10_000;
const RECORD_SYNC_STATUS_TIMEOUT_MS = 10_000;
const RECORD_SYNC_PAIR_TIMEOUT_MS = 30_000;

export type SyncRecordKind = "invoice" | "payment";

export type SyncUploadRecord = {
  id: string;
  kind: SyncRecordKind;
  number: string;
  data: unknown;
  deleted: boolean;
};

export type SyncDownloadRecord = {
  recordId: string;
  kind: string;
  number: string;
  data: unknown;
  deleted: boolean;
  seq: number;
  updatedAt: number;
  originDevice: string;
};

export type SyncFailureReason =
  | "not-configured"
  | "not-in-shop"
  | "offline"
  | "blocked"
  | "unknown-device"
  | "failed";

/** Device IDs on the wire: 12 lowercase hex, no dashes (same one-liner as serverBackup.ts). */
function wireDeviceId(deviceId: string): string {
  return deviceId.replace(/[^0-9A-Fa-f]/g, "").toLowerCase();
}

/** True only for a valid wire Device ID (12 lowercase hex). */
export function isValidWireDeviceId(deviceId: string): boolean {
  return /^[0-9a-f]{12}$/.test(wireDeviceId(deviceId));
}

/** In-memory store for tests (mirrors kvStore.ts `memoryKvStore`). */
export function memoryRecordSyncStore(): {
  store: PrefsStore;
  map: Map<string, string>;
} {
  const map = new Map<string, string>();
  return {
    map,
    store: {
      get: (k) => map.get(k) ?? null,
      set: (k, v) => void map.set(k, v),
      remove: (k) => void map.delete(k),
    },
  };
}

function clearKey(store: PrefsStore, key: string): void {
  if (typeof store.remove === "function") store.remove(key);
  else store.set(key, "");
}

function readValue(store: PrefsStore, key: string): string | null {
  const raw = store.get(key);
  return raw ? raw : null;
}

/** The bill-number series for an invoice type (same suffixes as documentNumber). */
export type BillSeries = "GST" | "NG" | "/E" | "/A";
export function seriesForInvoiceType(type: string): BillSeries | null {
  if (type === "Estimate") return "/E";
  if (type === "Advance receipt") return "/A";
  if (type === "GST invoice") return "GST";
  if (type === "Non-GST bill") return "NG";
  return null;
}

/** The trailing digits of a bill number, when it matches the shop prefix + series. */
export function numberSeq(
  number: string,
  prefix: string,
  series: BillSeries,
): number | null {
  if (series === "GST" || series === "NG") {
    const m = number.match(new RegExp(`^${series}-(\\d+)$`));
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isSafeInteger(n) ? n : null;
  }
  const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = number.match(new RegExp(`^${esc}/([EA])-(\\d+)$`));
  if (!m || `/${m[1]}` !== series) return null;
  const n = Number(m[2]);
  return Number.isSafeInteger(n) ? n : null;
}

/** Highest local bill number for a series (0 when the shop has none yet). */
export function existingMaxForSeries(
  invoices: Pick<Invoice, "number">[],
  type: string,
  prefix: string,
): number {
  const series = seriesForInvoiceType(type);
  if (series === null) return 0;
  let max = 0;
  for (const b of invoices) {
    const n = numberSeq(b.number, prefix, series);
    if (n !== null && n > max) max = n;
  }
  return max;
}

// --- Number reserve (local, synchronous — the counter never waits on the net) ---

export type NumberReserve = Record<string, string[]>;

export function loadNumberReserve(
  store: PrefsStore = localPrefsStore,
): NumberReserve {
  try {
    const raw = readValue(store, RECORD_SYNC_RESERVE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const out: NumberReserve = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === "string");
    }
    return out;
  } catch {
    return {};
  }
}

function saveNumberReserve(
  reserve: NumberReserve,
  store: PrefsStore = localPrefsStore,
): void {
  store.set(RECORD_SYNC_RESERVE_KEY, JSON.stringify(reserve));
}

/**
 * Take one reserved number for a bill type ("" / "/E" / "/A" bucket).
 * Null when the reserve is empty — the caller then falls back to the
 * local document number. Never throws.
 */
export function takeReservedNumber(
  type: string,
  store: PrefsStore = localPrefsStore,
): string | null {
  const series = seriesForInvoiceType(type);
  if (series === null) return null;
  const reserve = loadNumberReserve(store);
  const bucket = reserve[series] ?? [];
  // Purane version ke reserve kiye INV- number nayi series me istemal
  // nahi honge — galat pattern wale chhod do.
  let next = bucket.shift();
  while (next !== undefined && numberSeq(next, "", series) === null && (series === "GST" || series === "NG"))
    next = bucket.shift();
  reserve[series] = bucket;
  saveNumberReserve(reserve, store);
  return next ?? null;
}

// --- Shop + watermark state ---

export function loadShopId(store: PrefsStore = localPrefsStore): string | null {
  return readValue(store, RECORD_SYNC_SHOP_KEY);
}

function saveShopId(shopId: string, store: PrefsStore = localPrefsStore): void {
  store.set(RECORD_SYNC_SHOP_KEY, shopId);
}

export function loadLastSeq(store: PrefsStore = localPrefsStore): number {
  const raw = readValue(store, RECORD_SYNC_LAST_SEQ_KEY);
  const n = raw === null ? 0 : Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

function saveLastSeq(seq: number, store: PrefsStore = localPrefsStore): void {
  store.set(RECORD_SYNC_LAST_SEQ_KEY, String(seq));
}

export function loadLastSyncAt(store: PrefsStore = localPrefsStore): string | null {
  return readValue(store, RECORD_SYNC_LAST_KEY);
}

export function loadSyncReason(store: PrefsStore = localPrefsStore): string | null {
  return readValue(store, RECORD_SYNC_REASON_KEY);
}

function markSyncDone(store: PrefsStore = localPrefsStore): void {
  store.set(RECORD_SYNC_LAST_KEY, new Date().toISOString());
  clearKey(store, RECORD_SYNC_REASON_KEY);
}

function markSyncFailed(reason: string, store: PrefsStore = localPrefsStore): void {
  store.set(RECORD_SYNC_REASON_KEY, reason);
}

/** One-line Hindi explanation of a failed sync, for Settings/toasts. */
export function syncFailureText(reason: string | null): string {
  switch (reason) {
    case "not-configured":
      return "Sync is baar configure nahi hai";
    case "not-in-shop":
      return "Ye device abhi dukaan se juda nahi hai — Master app se PC jodo";
    case "offline":
      return "Internet nahi hai — net aate hi sync ho jayega";
    case "blocked":
      return "Is device ka sync block hai — developer se sampark karein";
    case "unknown-device":
      return "Device pehchana nahi gaya — pehle app kholkar activation check karein";
    default:
      return "Agle baar app kholne par dobara try hoga";
  }
}

export type SyncStatus = {
  joined: boolean;
  shopId: string | null;
  members: string[];
  lastSeq: number;
  reason?: SyncFailureReason;
};

function isAbortError(e: unknown): boolean {
  return (
    (e instanceof DOMException && e.name === "AbortError") ||
    (e instanceof Error && e.name === "AbortError")
  );
}

async function fetchJson(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchFn: typeof fetch,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { ...init, signal: controller.signal });
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

function reasonForStatus(status: number): SyncFailureReason {
  return status === 403
    ? "not-in-shop"
    : status === 404
      ? "unknown-device"
      : "failed";
}

/**
 * Is this device in a shop? GET /sync/status. 403 "not in a shop" is a
 * normal answer before pairing (not an error). Never throws.
 */
export async function fetchSyncStatus(
  deviceId: string,
  fetchFn: typeof fetch = fetch,
): Promise<SyncStatus> {
  const base = getLicenseServerUrl();
  if (!base) return { joined: false, shopId: null, members: [], lastSeq: 0, reason: "not-configured" };
  const wire = wireDeviceId(deviceId);
  try {
    const { ok, status, data } = await fetchJson(
      `${base}/sync/status?deviceId=${encodeURIComponent(wire)}`,
      { method: "GET" },
      RECORD_SYNC_STATUS_TIMEOUT_MS,
      fetchFn,
    );
    if (!ok) {
      if (status === 403) {
        const body = (data as { error?: unknown } | null) ?? null;
        return {
          joined: false,
          shopId: null,
          members: [],
          lastSeq: 0,
          reason: body?.error === "blocked" ? "blocked" : "not-in-shop",
        };
      }
      return { joined: false, shopId: null, members: [], lastSeq: 0, reason: reasonForStatus(status) };
    }
    const row = (data as { shopId?: unknown; members?: unknown; lastSeq?: unknown } | null) ?? null;
    return {
      joined: typeof row?.shopId === "string" && row.shopId.length > 0,
      shopId: typeof row?.shopId === "string" ? row.shopId : null,
      members: Array.isArray(row?.members)
        ? row.members.filter((m): m is string => typeof m === "string")
        : [],
      lastSeq: typeof row?.lastSeq === "number" ? row.lastSeq : 0,
    };
  } catch (e) {
    void isAbortError(e);
    return { joined: false, shopId: null, members: [], lastSeq: 0, reason: "offline" };
  }
}

export type ReserveNumbersResult =
  | { ok: true; numbers: string[] }
  | { ok: false; reason: SyncFailureReason };

/** Reserve a block of bill numbers from the shop counter. Never throws. */
export async function reserveNumbers(
  deviceId: string,
  type: string,
  prefix: string,
  count: number,
  existingMax: number,
  fetchFn: typeof fetch = fetch,
): Promise<ReserveNumbersResult> {
  const base = getLicenseServerUrl();
  if (!base) return { ok: false, reason: "not-configured" };
  const wire = wireDeviceId(deviceId);
  try {
    const { ok, status, data } = await fetchJson(
      `${base}/sync/numbers/reserve?deviceId=${encodeURIComponent(wire)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, prefix, count, existingMax, seriesVersion: 2 }),
      },
      RECORD_SYNC_RESERVE_TIMEOUT_MS,
      fetchFn,
    );
    if (!ok) return { ok: false, reason: reasonForStatus(status) };
    const row = (data as { numbers?: unknown } | null) ?? null;
    if (!Array.isArray(row?.numbers)) return { ok: false, reason: "failed" };
    return { ok: true, numbers: row.numbers.filter((n): n is string => typeof n === "string") };
  } catch (e) {
    void isAbortError(e);
    return { ok: false, reason: "offline" };
  }
}

/**
 * Refill every series bucket that is running low (background, after a
 * sync or a bill — never on the counter path). Only runs when the
 * device is in a shop. Never throws.
 */
export async function refillNumberReserve(
  data: Workspace,
  deviceId: string,
  store: PrefsStore = localPrefsStore,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  try {
    if (!loadShopId(store)) return;
    const reserve = loadNumberReserve(store);
    const seriesList: { type: string; series: BillSeries }[] = [
      { type: "GST invoice", series: "GST" },
      { type: "Non-GST bill", series: "NG" },
      { type: "Estimate", series: "/E" },
      { type: "Advance receipt", series: "/A" },
    ];
    let changed = false;
    for (const { type, series } of seriesList) {
      const bucket = reserve[series] ?? [];
      if (bucket.length >= RECORD_SYNC_RESERVE_LOW) continue;
      const want = RECORD_SYNC_RESERVE_BLOCK - bucket.length;
      const res = await reserveNumbers(
        deviceId,
        type,
        data.profile.prefix,
        want,
        existingMaxForSeries(data.invoices, type, data.profile.prefix),
        fetchFn,
      );
      if (res.ok && res.numbers.length > 0) {
        reserve[series] = [...bucket, ...res.numbers];
        changed = true;
      }
    }
    if (changed) saveNumberReserve(reserve, store);
  } catch {
    // Background refill must never break billing.
  }
}

// --- Outbox (records waiting to upload) ---

export function loadOutbox(
  store: PrefsStore = localPrefsStore,
): SyncUploadRecord[] {
  try {
    const raw = readValue(store, RECORD_SYNC_OUTBOX_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is SyncUploadRecord =>
        typeof r === "object" &&
        r !== null &&
        typeof (r as { id?: unknown }).id === "string" &&
        ((r as { kind?: unknown }).kind === "invoice" ||
          (r as { kind?: unknown }).kind === "payment"),
    );
  } catch {
    return [];
  }
}

function saveOutbox(records: SyncUploadRecord[], store: PrefsStore = localPrefsStore): void {
  store.set(RECORD_SYNC_OUTBOX_KEY, JSON.stringify(records));
}

/**
 * Queue a record for upload. Same id twice → the newer state replaces
 * the older one (a void after a finalize uploads only the voided
 * version). Oldest records drop first past the cap. Never throws.
 */
export function queueRecord(
  record: SyncUploadRecord,
  store: PrefsStore = localPrefsStore,
): void {
  try {
    const outbox = loadOutbox(store).filter((r) => r.id !== record.id);
    outbox.push(record);
    while (outbox.length > RECORD_SYNC_OUTBOX_MAX) outbox.shift();
    saveOutbox(outbox, store);
  } catch {
    // Queueing must never break the counter flow.
  }
}

export function buildUploadRecord(invoice: Invoice): SyncUploadRecord {
  return {
    id: invoice.id,
    kind: "invoice",
    number: invoice.number,
    data: invoice,
    deleted: false,
  };
}

/** A khata payment is its own sync record (kind "payment") — small,
 * immutable, append-only. Payments are not bills, so they carry no number. */
export function buildPaymentUploadRecord(
  payment: KhataPayment,
): SyncUploadRecord {
  return {
    id: payment.id,
    kind: "payment",
    number: "",
    data: payment,
    deleted: false,
  };
}

export function buildTombstone(id: string, number: string): SyncUploadRecord {
  return { id, kind: "invoice", number, data: {}, deleted: true };
}

export type FlushOutboxResult =
  | { uploaded: true; count: number }
  | { uploaded: false; reason: SyncFailureReason };

/**
 * Upload everything queued. On success the uploaded ids leave the
 * outbox; on any failure they stay for the next try. A 403
 * "not in a shop" keeps them too (pairing later still syncs them) and
 * records today's date, so an unpaired shop does not retry the upload
 * on every single bill. Never throws.
 */
export async function flushOutbox(
  deviceId: string,
  store: PrefsStore = localPrefsStore,
  fetchFn: typeof fetch = fetch,
): Promise<FlushOutboxResult> {
  const outbox = loadOutbox(store);
  if (outbox.length === 0) return { uploaded: true, count: 0 };
  if (
    !loadShopId(store) &&
    readValue(store, RECORD_SYNC_SHOP_CHECK_KEY) === localDay()
  ) {
    return { uploaded: false, reason: "not-in-shop" };
  }
  const base = getLicenseServerUrl();
  if (!base) return { uploaded: false, reason: "not-configured" };
  const wire = wireDeviceId(deviceId);
  try {
    const { ok, status, data } = await fetchJson(
      `${base}/sync/upload?deviceId=${encodeURIComponent(wire)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ records: outbox.slice(0, 50) }),
      },
      RECORD_SYNC_UPLOAD_TIMEOUT_MS,
      fetchFn,
    );
    if (!ok) {
      const reason = reasonForStatus(status);
      if (reason === "not-in-shop") {
        store.set(RECORD_SYNC_SHOP_CHECK_KEY, localDay());
        markSyncFailed(reason, store);
      }
      return { uploaded: false, reason };
    }
    const row = (data as { stored?: unknown } | null) ?? null;
    const stored = Array.isArray(row?.stored)
      ? row.stored.filter((x): x is string => typeof x === "string")
      : [];
    const kept = outbox.filter((r) => !stored.includes(r.id));
    saveOutbox(kept, store);
    return { uploaded: true, count: stored.length };
  } catch (e) {
    void isAbortError(e);
    return { uploaded: false, reason: "offline" };
  }
}

// --- Applying downloaded records (pure merge — unit-testable) ---

function isInvoiceLike(value: unknown): value is Invoice {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.number === "string" &&
    typeof v.type === "string" &&
    ["Non-GST bill", "GST invoice", "Estimate", "Advance receipt"].includes(v.type) &&
    Array.isArray(v.lines) &&
    typeof v.totalPaise === "number" &&
    typeof v.paidPaise === "number" &&
    typeof v.balancePaise === "number"
  );
}

/** Apply one stock movement when the product exists here; skip silently when it does not. */
function applyMovement(
  products: Workspace["products"],
  productId: string,
  delta: number,
): void {
  const p = products.find((x) => x.id === productId);
  if (p) p.stock += delta;
}

export type ApplyRemoteResult = {
  workspace: Workspace;
  applied: string[];
  skipped: string[];
};

/**
 * Merge downloaded records into a copy of the workspace, oldest first.
 * - New invoice id → push it + apply its stock movements (sale only,
 *   products that exist here).
 * - Same id, incoming voided + local not voided → void it + reverse stock.
 * - Deleted tombstone → remove the invoice + reverse stock (sale, not voided).
 * - Own bill echoed back, or a void that is already applied → skip.
 * - A void is never undone, and a record that is not invoice-shaped is skipped.
 * Never throws — a bad record is skipped, never breaks the merge.
 */
export function applyRemoteRecords(
  workspace: Workspace,
  records: SyncDownloadRecord[],
): ApplyRemoteResult {
  const next = structuredClone(workspace);
  const applied: string[] = [];
  const skipped: string[] = [];
  for (const rec of records) {
    try {
      if (rec.kind === "payment") {
        // Khata payment: immutable and append-only — a new id is added,
        // a known id is skipped, a malformed one is skipped.
        if (rec.deleted) {
          skipped.push(rec.recordId);
          continue;
        }
        const p = khataPaymentSchema.parse(rec.data);
        if (!next.khataPayments) next.khataPayments = [];
        if (next.khataPayments.some((x) => x.id === p.id)) {
          skipped.push(rec.recordId);
          continue;
        }
        next.khataPayments.push(p);
        applied.push(rec.recordId);
        continue;
      }
      if (rec.kind !== "invoice") {
        skipped.push(rec.recordId);
        continue;
      }
      const local = next.invoices.find((b) => b.id === rec.recordId);
      if (rec.deleted) {
        if (!local) {
          skipped.push(rec.recordId);
          continue;
        }
        if (!local.voidedAt) {
          for (const m of postings(local, true).movements)
            applyMovement(next.products, m.productId, m.delta);
        }
        next.invoices = next.invoices.filter((b) => b.id !== rec.recordId);
        applied.push(rec.recordId);
        continue;
      }
      if (!isInvoiceLike(rec.data)) {
        skipped.push(rec.recordId);
        continue;
      }
      const incoming = rec.data;
      if (!local) {
        next.invoices.push(structuredClone(incoming));
        for (const m of postings(incoming).movements)
          applyMovement(next.products, m.productId, m.delta);
        applied.push(rec.recordId);
        continue;
      }
      if (incoming.voidedAt && !local.voidedAt) {
        local.voidedAt = incoming.voidedAt;
        if (incoming.creditNote) local.creditNote = structuredClone(incoming.creditNote);
        for (const m of postings(local, true).movements)
          applyMovement(next.products, m.productId, m.delta);
        applied.push(rec.recordId);
        continue;
      }
      skipped.push(rec.recordId);
    } catch {
      skipped.push(rec.recordId);
    }
  }
  return { workspace: next, applied, skipped };
}

// --- Download + full open sync ---

export type DownloadRecordsResult =
  | { ok: true; records: SyncDownloadRecord[]; lastSeq: number }
  | { ok: false; reason: SyncFailureReason };

/** Download the shop's records newer than sinceSeq. Never throws. */
export async function downloadRecords(
  deviceId: string,
  sinceSeq: number,
  fetchFn: typeof fetch = fetch,
): Promise<DownloadRecordsResult> {
  const base = getLicenseServerUrl();
  if (!base) return { ok: false, reason: "not-configured" };
  const wire = wireDeviceId(deviceId);
  try {
    const { ok, status, data } = await fetchJson(
      `${base}/sync/records?deviceId=${encodeURIComponent(wire)}&sinceSeq=${sinceSeq}`,
      { method: "GET" },
      RECORD_SYNC_DOWNLOAD_TIMEOUT_MS,
      fetchFn,
    );
    if (!ok) return { ok: false, reason: reasonForStatus(status) };
    const row = (data as { records?: unknown; lastSeq?: unknown } | null) ?? null;
    if (!Array.isArray(row?.records) || typeof row?.lastSeq !== "number") {
      return { ok: false, reason: "failed" };
    }
    const records = row.records.filter(
      (r): r is SyncDownloadRecord =>
        typeof r === "object" &&
        r !== null &&
        typeof (r as { recordId?: unknown }).recordId === "string" &&
        typeof (r as { seq?: unknown }).seq === "number",
    );
    return { ok: true, records, lastSeq: row.lastSeq };
  } catch (e) {
    void isAbortError(e);
    return { ok: false, reason: "offline" };
  }
}

export type SyncOnOpenResult = {
  /** The workspace after applying downloads (same reference when nothing changed). */
  workspace: Workspace;
  joined: boolean;
  applied: string[];
  uploaded: number;
  reason?: SyncFailureReason;
};

/**
 * Full sync on app open / tick: learn the shop, download + apply new
 * records, flush the outbox, refill the number reserve. Never throws —
 * a failure leaves the local workspace untouched and records the reason.
 */
export async function syncOnOpen(
  data: Workspace,
  deviceId: string,
  store: PrefsStore = localPrefsStore,
  fetchFn: typeof fetch = fetch,
): Promise<SyncOnOpenResult> {
  const fallback: SyncOnOpenResult = {
    workspace: data,
    joined: false,
    applied: [],
    uploaded: 0,
  };
  try {
    if (!isValidWireDeviceId(deviceId)) return fallback;
    const status = await fetchSyncStatus(deviceId, fetchFn);
    if (!status.joined) {
      if (status.reason === "not-in-shop") {
        store.set(RECORD_SYNC_SHOP_CHECK_KEY, localDay());
        markSyncFailed("not-in-shop", store);
      } else if (status.reason) {
        markSyncFailed(status.reason, store);
      }
      return { ...fallback, reason: status.reason };
    }
    saveShopId(status.shopId ?? "", store);
    let workspace = data;
    let applied: string[] = [];
    const down = await downloadRecords(deviceId, loadLastSeq(store), fetchFn);
    if (down.ok) {
      saveLastSeq(down.lastSeq, store);
      if (down.records.length > 0) {
        const merged = applyRemoteRecords(data, down.records);
        workspace = merged.workspace;
        applied = merged.applied;
      }
    } else {
      markSyncFailed(down.reason, store);
    }
    const flushed = await flushOutbox(deviceId, store, fetchFn);
    await refillNumberReserve(workspace, deviceId, store, fetchFn);
    markSyncDone(store);
    return {
      workspace,
      joined: true,
      applied,
      uploaded: flushed.uploaded ? flushed.count : 0,
      reason: down.ok ? undefined : down.reason,
    };
  } catch {
    return fallback;
  }
}

// --- Mutation hook (called from Demo perform — fire and forget) ---

type MutationAction = "invoice" | "void" | "deleteInvoice" | string;

/**
 * After a successful local mutation, queue the record and try to
 * upload it at once. Called fire-and-forget from perform() — it must
 * never throw and never delay the counter flow. A bill made before
 * pairing still queues (the outbox survives until pairing), and a
 * failed upload stays queued for the next open.
 */
export async function afterMutation(
  action: MutationAction,
  payload: unknown,
  prev: Workspace,
  next: Workspace,
  store: PrefsStore = localPrefsStore,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  try {
    if (
      action !== "invoice" &&
      action !== "void" &&
      action !== "deleteInvoice" &&
      action !== "khataPayment"
    )
      return;
    if (action === "khataPayment") {
      const pid = (payload as { payment?: { id?: unknown } } | null)?.payment
        ?.id;
      if (typeof pid !== "string" || !pid) return;
      const p = next.khataPayments.find((x) => x.id === pid);
      if (!p) return;
      queueRecord(buildPaymentUploadRecord(p), store);
    } else if (action === "deleteInvoice") {
      const id = (payload as { id?: unknown } | null)?.id;
      if (typeof id !== "string" || !id) return;
      const old = prev.invoices.find((b) => b.id === id);
      if (!old) return;
      queueRecord(buildTombstone(id, old.number), store);
    } else {
      const id = (payload as { id?: unknown } | null)?.id;
      if (typeof id !== "string" || !id) return;
      const b = next.invoices.find((x) => x.id === id);
      if (!b) return;
      queueRecord(buildUploadRecord(b), store);
      // Converting an estimate: the source estimate's convertedTo
      // changed too — sync it, or the other device still offers it.
      if (action === "invoice" && b.input?.sourceEstimate) {
        const src = next.invoices.find((x) => x.id === b.input.sourceEstimate);
        if (src) queueRecord(buildUploadRecord(src), store);
      }
    }
    const deviceId = await getDeviceId().catch(() => "");
    if (!deviceId || !isValidWireDeviceId(deviceId)) return;
    await flushOutbox(deviceId, store, fetchFn);
    await refillNumberReserve(next, deviceId, store, fetchFn);
  } catch {
    // The counter flow already succeeded — sync must never undo that.
  }
}

// --- Admin pairing (Master app only — throws, like transferServerBackup) ---

/**
 * Pair two devices into one shop (admin — Ajay in the Master app).
 * THROWS on failure (not configured, unauthorized, invalid ids, one
 * device already in another shop, network) — the Master UI shows the
 * error. Both ids are validated before any network call.
 */
export async function pairShopDevices(
  shopDeviceId: string,
  memberDeviceId: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ shopId: string; members: string[] }> {
  const shop = wireDeviceId(shopDeviceId);
  const member = wireDeviceId(memberDeviceId);
  if (!isValidWireDeviceId(shop) || !isValidWireDeviceId(member))
    throw Error("Device ID galat hai. Sahi 12-character Device ID daalein.");
  if (shop === member)
    throw Error("Dono Device ID ek jaise hain — alag device chunein.");
  const base = getLicenseServerUrl();
  if (!base)
    throw Error("License server is not configured in this build.");
  const token = getLicenseAdminToken();
  if (!token)
    throw Error("Admin token configure nahi hai — Master build ka token check karein.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RECORD_SYNC_PAIR_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetchFn(`${base}/admin/sync/pair`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ shopDeviceId: shop, memberDeviceId: member }),
    });
  } catch (e) {
    if (isAbortError(e))
      throw Error("Request time out ho gaya — dobara try karein.");
    throw Error("Network error — internet check karke dobara try karein.");
  } finally {
    clearTimeout(timer);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (res.ok) {
    const row = (data as { shopId?: unknown; members?: unknown } | null) ?? null;
    return {
      shopId: typeof row?.shopId === "string" ? row.shopId : shop,
      members: Array.isArray(row?.members)
        ? row.members.filter((m): m is string => typeof m === "string")
        : [shop, member],
    };
  }
  if (res.status === 401)
    throw Error("Admin token galat hai — Master app ka token check karein.");
  if (res.status === 409)
    throw Error("Ek device pehle se kisi aur dukaan se juda hai — pehle use alag karen.");
  if (res.status === 400)
    throw Error("Device ID galat hai. Sahi 12-character Device ID daalein.");
  throw Error(`PC jodne me fail ho gaya (${res.status}).`);
}
