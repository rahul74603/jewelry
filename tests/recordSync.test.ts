/**
 * Tests for record-level sync (PC + mobile one shop, v1.0.66):
 * bill-number reserve, outbox, the pure merge of downloaded records,
 * the network calls (fake fetch), the full on-open sync, and the
 * server-number override in demoMutation.
 */
import { it, expect, describe, vi, beforeEach, afterEach } from "vitest";
import {
  afterMutation,
  applyRemoteRecords,
  buildPaymentUploadRecord,
  buildTombstone,
  buildUploadRecord,
  downloadRecords,
  existingMaxForSeries,
  flushOutbox,
  loadLastSeq,
  loadNumberReserve,
  loadOutbox,
  loadShopId,
  memoryRecordSyncStore,
  numberSeq,
  queueRecord,
  reserveNumbers,
  seriesForInvoiceType,
  syncOnOpen,
  takeReservedNumber,
  type SyncDownloadRecord,
} from "../src/lib/recordSync";
import { demoMutation, seedDemo } from "../src/lib/demo";
import { localDay } from "../src/lib/backup";
import { calculateInvoice } from "../functions/src/core/billing";
import { key } from "../src/lib/format";
import {
  emptyWorkspace,
  makeProfile,
  type Invoice,
  type Workspace,
} from "../functions/src/core/model";

const BASE = "https://aurum-license-server.test.workers.dev";
const TOKEN = "test-admin-token-123";
const DEVICE = "aabbccddeeff";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type FetchCall = [string, RequestInit | undefined];

function recordingFetch(
  impl: (url: string, init?: RequestInit) => Response | Error,
): { fetchFn: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push([url, init]);
    const out = impl(url, init);
    if (out instanceof Error) throw out;
    return out;
  }) as typeof fetch;
  return { fetchFn, calls };
}

function sampleWorkspace(): Workspace {
  const w = emptyWorkspace(
    makeProfile("Test Jewellers", "Test Owner", "test@example.com"),
  );
  w.profile.prefix = "INV";
  w.products.push({
    id: "prod-1",
    name: "Gold Ring",
    sku: "GR-001",
    category: "Rings",
    metal: "Gold",
    purity: "22K",
    gross: 5,
    stone: 0,
    deduction: 0,
    stock: 2,
    cost: 10000,
    makingMode: "Fixed",
    making: 500,
    hsn: "7113",
    huid: "HUID-1",
  });
  return w;
}

function saleInvoice(
  id: string,
  number: string,
  extra: Record<string, unknown> = {},
): Invoice {
  return {
    id,
    number,
    issuedAt: "2026-11-30T09:00:00.000Z",
    type: "Non-GST bill",
    customer: null,
    shop: sampleWorkspace().profile,
    lines: [{ productId: "prod-1", quantity: 1 }],
    subtotalPaise: 100000,
    taxPaise: 0,
    roundOffPaise: 0,
    totalPaise: 100000,
    paidPaise: 100000,
    balancePaise: 0,
    mode: "Cash",
    input: {},
    ...extra,
  } as unknown as Invoice;
}

function downloadRecord(
  invoice: Invoice,
  seq: number,
  extra: Partial<SyncDownloadRecord> = {},
): SyncDownloadRecord {
  return {
    recordId: invoice.id,
    kind: "invoice",
    number: invoice.number,
    data: invoice,
    deleted: false,
    seq,
    updatedAt: 1,
    originDevice: "112233445566",
    ...extra,
  };
}

describe("seriesForInvoiceType / numberSeq / existingMaxForSeries", () => {
  it("maps types to series, and rejects credit notes + unknown types", () => {
    expect(seriesForInvoiceType("Non-GST bill")).toBe("NG");
    expect(seriesForInvoiceType("GST invoice")).toBe("GST");
    expect(seriesForInvoiceType("Estimate")).toBe("/E");
    expect(seriesForInvoiceType("Advance receipt")).toBe("/A");
    expect(seriesForInvoiceType("Credit note")).toBeNull();
    expect(seriesForInvoiceType("Nope")).toBeNull();
  });

  it("parses the trailing digits only for the matching prefix + series", () => {
    expect(numberSeq("GST-0001", "INV", "GST")).toBe(1);
    expect(numberSeq("NG-10000", "INV", "NG")).toBe(10000);
    expect(numberSeq("GST-0001", "INV", "NG")).toBeNull();
    expect(numberSeq("INV-01171", "INV", "GST")).toBeNull();
    expect(numberSeq("INV/E-01001", "INV", "/E")).toBe(1001);
    expect(numberSeq("SON-01171", "INV", "")).toBeNull();
    expect(numberSeq("INV-ABC", "INV", "")).toBeNull();
  });

  it("existingMaxForSeries takes the max per series", () => {
    const invoices = [
      { number: "INV-01171" },
      { number: "NG-0007" },
      { number: "GST-0003" },
      { number: "INV/E-01005" },
    ];
    expect(existingMaxForSeries(invoices, "Non-GST bill", "INV")).toBe(7);
    expect(existingMaxForSeries(invoices, "GST invoice", "INV")).toBe(3);
    expect(existingMaxForSeries(invoices, "Estimate", "INV")).toBe(1005);
    expect(existingMaxForSeries(invoices, "Advance receipt", "INV")).toBe(0);
  });
});

describe("takeReservedNumber", () => {
  it("consumes from the right series bucket and returns null when empty", () => {
    const { store } = memoryRecordSyncStore();
    store.set(
      "aurum:recordsync:reserve",
      JSON.stringify({ NG: ["INV-01171", "NG-0001", "NG-0002"], "/E": ["INV/E-01001"] }),
    );
    expect(takeReservedNumber("Non-GST bill", store)).toBe("NG-0001");
    expect(takeReservedNumber("Estimate", store)).toBe("INV/E-01001");
    expect(takeReservedNumber("Estimate", store)).toBeNull();
    expect(takeReservedNumber("Advance receipt", store)).toBeNull();
    expect(takeReservedNumber("Credit note", store)).toBeNull();
    expect(loadNumberReserve(store)).toEqual({ NG: ["NG-0002"], "/E": [], "/A": [] });
  });
});

describe("queueRecord", () => {
  it("dedupes by id — the newer state replaces the older one", () => {
    const { store } = memoryRecordSyncStore();
    const first = saleInvoice("inv-1", "INV-01171");
    queueRecord(buildUploadRecord(first), store);
    const voided = saleInvoice("inv-1", "INV-01171", {
      voidedAt: "2026-11-30T10:00:00.000Z",
    });
    queueRecord(buildUploadRecord(voided), store);
    const outbox = loadOutbox(store);
    expect(outbox).toHaveLength(1);
    expect((outbox[0].data as Invoice).voidedAt).toBe("2026-11-30T10:00:00.000Z");
  });

  it("buildTombstone marks a delete with empty data", () => {
    expect(buildTombstone("inv-9", "INV-01179")).toEqual({
      id: "inv-9",
      kind: "invoice",
      number: "INV-01179",
      data: {},
      deleted: true,
    });
  });
});

describe("applyRemoteRecords", () => {
  it("a new sale bill lands with its stock movement", () => {
    const w = sampleWorkspace();
    const { workspace, applied, skipped } = applyRemoteRecords(w, [
      downloadRecord(saleInvoice("inv-1", "INV-01171"), 1),
    ]);
    expect(applied).toEqual(["inv-1"]);
    expect(skipped).toEqual([]);
    expect(workspace.invoices).toHaveLength(1);
    expect(workspace.invoices[0].number).toBe("INV-01171");
    expect(workspace.products[0].stock).toBe(1);
    expect(w.products[0].stock).toBe(2);
  });

  it("a new bill for an unknown product still lands, stock untouched", () => {
    const w = sampleWorkspace();
    const bill = saleInvoice("inv-1", "INV-01171");
    (bill.lines as { productId: string }[])[0].productId = "prod-other";
    const { workspace, applied } = applyRemoteRecords(w, [
      downloadRecord(bill, 1),
    ]);
    expect(applied).toEqual(["inv-1"]);
    expect(workspace.invoices).toHaveLength(1);
    expect(workspace.products[0].stock).toBe(2);
  });

  it("an estimate lands without touching stock", () => {
    const w = sampleWorkspace();
    const est = saleInvoice("est-1", "INV/E-01001", { type: "Estimate" });
    const { workspace } = applyRemoteRecords(w, [downloadRecord(est, 1)]);
    expect(workspace.invoices).toHaveLength(1);
    expect(workspace.products[0].stock).toBe(2);
  });

  it("a void update voids the local bill and reverses stock", () => {
    const w = sampleWorkspace();
    w.invoices.push(saleInvoice("inv-1", "INV-01171"));
    w.products[0].stock = 1;
    const voided = saleInvoice("inv-1", "INV-01171", {
      voidedAt: "2026-11-30T10:00:00.000Z",
      creditNote: { number: "INV/C-01001", issuedAt: "2026-11-30T10:00:00.000Z", reason: "r", shop: w.profile },
    });
    const { workspace, applied } = applyRemoteRecords(w, [
      downloadRecord(voided, 2),
    ]);
    expect(applied).toEqual(["inv-1"]);
    expect(workspace.invoices[0].voidedAt).toBe("2026-11-30T10:00:00.000Z");
    expect(workspace.products[0].stock).toBe(2);
  });

  it("an own bill echoed back and an already-applied void are skipped, never un-voided", () => {
    const w = sampleWorkspace();
    const local = saleInvoice("inv-1", "INV-01171", {
      voidedAt: "2026-11-30T10:00:00.000Z",
    });
    w.invoices.push(local);
    const echo = saleInvoice("inv-1", "INV-01171");
    const { applied, skipped } = applyRemoteRecords(w, [
      downloadRecord(echo, 1),
      downloadRecord(local, 2),
    ]);
    expect(applied).toEqual([]);
    expect(skipped).toEqual(["inv-1", "inv-1"]);
    expect(w.invoices[0].voidedAt).toBe("2026-11-30T10:00:00.000Z");
  });

  it("a delete tombstone removes the bill and reverses stock; a voided bill is not reversed twice", () => {
    const w = sampleWorkspace();
    w.invoices.push(saleInvoice("inv-1", "INV-01171"));
    w.products[0].stock = 1;
    const tomb = downloadRecord(saleInvoice("inv-1", "INV-01171"), 3, {
      deleted: true,
      data: {},
    });
    const first = applyRemoteRecords(w, [tomb]);
    expect(first.applied).toEqual(["inv-1"]);
    expect(first.workspace.invoices).toHaveLength(0);
    expect(first.workspace.products[0].stock).toBe(2);

    const w2 = sampleWorkspace();
    w2.invoices.push(
      saleInvoice("inv-1", "INV-01171", { voidedAt: "2026-11-30T10:00:00.000Z" }),
    );
    w2.products[0].stock = 2;
    const second = applyRemoteRecords(w2, [tomb]);
    expect(second.workspace.invoices).toHaveLength(0);
    expect(second.workspace.products[0].stock).toBe(2);
  });

  it("a tombstone for an unknown bill and a malformed record are skipped", () => {
    const w = sampleWorkspace();
    const { applied, skipped } = applyRemoteRecords(w, [
      downloadRecord(saleInvoice("inv-9", "INV-01179"), 1, {
        deleted: true,
        data: {},
      }),
      {
        recordId: "bad-1",
        kind: "invoice",
        number: "INV-01180",
        data: { id: "bad-1", number: "INV-01180" },
        deleted: false,
        seq: 2,
        updatedAt: 1,
        originDevice: "112233445566",
      },
    ]);
    expect(applied).toEqual([]);
    expect(skipped).toEqual(["inv-9", "bad-1"]);
    expect(w.invoices).toHaveLength(0);
  });
});

describe("reserveNumbers / flushOutbox / downloadRecords", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_LICENSE_SERVER_URL", BASE);
    vi.stubEnv("VITE_LICENSE_ADMIN_TOKEN", TOKEN);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reserveNumbers posts type + prefix + count + existingMax and returns the block", async () => {
    const { fetchFn, calls } = recordingFetch(() =>
      jsonResponse({ ok: true, numbers: ["INV-01171", "INV-01172"] }),
    );
    const res = await reserveNumbers(DEVICE, "Non-GST bill", "INV", 2, 1170, fetchFn);
    expect(res).toEqual({ ok: true, numbers: ["INV-01171", "INV-01172"] });
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(`${BASE}/sync/numbers/reserve?deviceId=${DEVICE}`);
    expect(JSON.parse(String(calls[0][1]?.body))).toEqual({
      type: "Non-GST bill",
      prefix: "INV",
      count: 2,
      existingMax: 1170,
      seriesVersion: 2,
    });
  });

  it("reserveNumbers maps 403 to not-in-shop and a throw to offline", async () => {
    const { fetchFn } = recordingFetch(() => jsonResponse({ error: "not in a shop" }, 403));
    expect(await reserveNumbers(DEVICE, "Non-GST bill", "INV", 5, 0, fetchFn)).toEqual({
      ok: false,
      reason: "not-in-shop",
    });
    const throwing = recordingFetch(() => Error("down"));
    expect(await reserveNumbers(DEVICE, "Non-GST bill", "INV", 5, 0, throwing.fetchFn)).toEqual({
      ok: false,
      reason: "offline",
    });
  });

  it("flushOutbox uploads the queue and clears it; a 403 keeps it and records today", async () => {
    const { store } = memoryRecordSyncStore();
    store.set("aurum:recordsync:shop", "aabbccddeeff");
    queueRecord(buildUploadRecord(saleInvoice("inv-1", "INV-01171")), store);
    const { fetchFn } = recordingFetch(() => jsonResponse({ ok: true, stored: ["inv-1"], seq: 1 }));
    const up = await flushOutbox(DEVICE, store, fetchFn);
    expect(up).toEqual({ uploaded: true, count: 1 });
    expect(loadOutbox(store)).toEqual([]);

    queueRecord(buildUploadRecord(saleInvoice("inv-2", "INV-01172")), store);
    const blocked = recordingFetch(() => jsonResponse({ error: "not in a shop" }, 403));
    const down = await flushOutbox(DEVICE, store, blocked.fetchFn);
    expect(down).toEqual({ uploaded: false, reason: "not-in-shop" });
    expect(loadOutbox(store)).toHaveLength(1);
    expect(store.get("aurum:recordsync:shopcheck")).toBe(localDay());
  });

  it("downloadRecords parses records + lastSeq and maps 404", async () => {
    const { fetchFn } = recordingFetch(() =>
      jsonResponse({
        ok: true,
        records: [downloadRecord(saleInvoice("inv-1", "INV-01171"), 1)],
        lastSeq: 1,
      }),
    );
    const res = await downloadRecords(DEVICE, 0, fetchFn);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.records).toHaveLength(1);
      expect(res.lastSeq).toBe(1);
    }
    const missing = recordingFetch(() => jsonResponse({ error: "unknown device" }, 404));
    expect(await downloadRecords(DEVICE, 0, missing.fetchFn)).toEqual({
      ok: false,
      reason: "unknown-device",
    });
  });
});

describe("syncOnOpen", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_LICENSE_SERVER_URL", BASE);
    vi.stubEnv("VITE_LICENSE_ADMIN_TOKEN", TOKEN);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function routingFetch() {
    return recordingFetch((url) => {
      if (url.includes("/sync/status")) {
        return jsonResponse({ ok: true, shopId: "aabbccddeeff", members: [DEVICE, "112233445566"], lastSeq: 1 });
      }
      if (url.includes("/sync/records")) {
        return jsonResponse({
          ok: true,
          records: [downloadRecord(saleInvoice("inv-1", "INV-01171"), 1)],
          lastSeq: 1,
        });
      }
      if (url.includes("/sync/upload")) {
        return jsonResponse({ ok: true, stored: ["inv-2"], seq: 2 });
      }
      if (url.includes("/sync/numbers/reserve")) {
        return jsonResponse({ ok: true, numbers: ["INV-01180", "INV-01181", "INV-01182", "INV-01183", "INV-01184"] });
      }
      return jsonResponse({ error: "not found" }, 404);
    });
  }

  it("joins, downloads + applies, flushes the outbox and refills the reserve", async () => {
    const { store } = memoryRecordSyncStore();
    const w = sampleWorkspace();
    queueRecord(buildUploadRecord(saleInvoice("inv-2", "INV-01172")), store);
    const { fetchFn } = routingFetch();
    const res = await syncOnOpen(w, DEVICE, store, fetchFn);
    expect(res.joined).toBe(true);
    expect(res.applied).toEqual(["inv-1"]);
    expect(res.uploaded).toBe(1);
    expect(res.workspace.invoices).toHaveLength(1);
    expect(res.workspace.invoices[0].number).toBe("INV-01171");
    expect(res.workspace.products[0].stock).toBe(1);
    expect(loadShopId(store)).toBe("aabbccddeeff");
    expect(loadLastSeq(store)).toBe(1);
    expect(loadOutbox(store)).toEqual([]);
    expect(loadNumberReserve(store)["GST"]).toHaveLength(5);
  });

  it("a device with no shop stays local and records the reason", async () => {
    const { store } = memoryRecordSyncStore();
    const w = sampleWorkspace();
    const { fetchFn } = recordingFetch(() => jsonResponse({ error: "not in a shop" }, 403));
    const res = await syncOnOpen(w, DEVICE, store, fetchFn);
    expect(res.joined).toBe(false);
    expect(res.reason).toBe("not-in-shop");
    expect(res.workspace).toBe(w);
    expect(loadShopId(store)).toBeNull();
  });

  it("an offline status check leaves the workspace untouched", async () => {
    const { store } = memoryRecordSyncStore();
    const w = sampleWorkspace();
    const { fetchFn } = recordingFetch(() => Error("down"));
    const res = await syncOnOpen(w, DEVICE, store, fetchFn);
    expect(res.joined).toBe(false);
    expect(res.reason).toBe("offline");
    expect(res.workspace).toBe(w);
  });
});

describe("demoMutation serverNumber override", () => {
  it("a reserved number wins over the local count; without one the local number is used", () => {
    const w = seedDemo();
    const product = w.products[0];
    const customerId = w.customers[0]?.id ?? "";
    const input = {
      id: key(),
      customerId,
      type: "Non-GST bill",
      items: [
        {
          productId: product.id,
          quantity: 1,
          makingMode: product.makingMode,
          making: product.making,
          wastagePct: 0,
          stoneValue: 0,
          otherCharges: 0,
          discount: 0,
        },
      ],
      paid: 0,
      settlement: "part",
      mode: "Cash",
    };
    const preview = calculateInvoice(w, input as never, new Date().toISOString(), "Preview");
    const full = {
      ...input,
      paid: preview.totalPaise / 100,
      confirmation: { totalPaise: preview.totalPaise, balancePaise: 0 },
    };
    const reserved = demoMutation(w, "invoice", { ...full, serverNumber: "NG-0009" });
    expect(reserved.invoices[reserved.invoices.length - 1].number).toBe("NG-0009");
    const local = demoMutation(w, "invoice", { ...full, id: key() });
    const lastLocal = local.invoices[local.invoices.length - 1].number;
    expect(lastLocal).not.toBe("NG-0009");
    expect(lastLocal.startsWith("NG-")).toBe(true);
  });
});

describe("khata payment sync (v1.0.67)", () => {
  const payment = {
    id: "pay-1",
    customerId: "c-1",
    at: "2026-12-01T10:00:00.000Z",
    amountPaise: 50000,
    mode: "Cash" as const,
    note: "",
  };

  function paymentRecord(
    seq: number,
    extra: Partial<SyncDownloadRecord> = {},
  ): SyncDownloadRecord {
    return {
      recordId: payment.id,
      kind: "payment",
      number: "",
      data: payment,
      deleted: false,
      seq,
      updatedAt: 1,
      originDevice: "112233445566",
      ...extra,
    };
  }

  it("buildPaymentUploadRecord carries kind payment and no number", () => {
    expect(buildPaymentUploadRecord(payment)).toEqual({
      id: "pay-1",
      kind: "payment",
      number: "",
      data: payment,
      deleted: false,
    });
  });

  it("a payment record lands in khataPayments on the other device", () => {
    const w = sampleWorkspace();
    const { workspace, applied, skipped } = applyRemoteRecords(w, [
      paymentRecord(1),
    ]);
    expect(applied).toEqual(["pay-1"]);
    expect(skipped).toEqual([]);
    expect(workspace.khataPayments).toHaveLength(1);
    expect(workspace.khataPayments[0].amountPaise).toBe(50000);
    expect(w.khataPayments).toHaveLength(0);
  });

  it("a duplicate payment and a malformed payment are skipped", () => {
    const w = sampleWorkspace();
    w.khataPayments.push({ ...payment });
    const bad = paymentRecord(2, {
      recordId: "pay-2",
      data: { ...payment, id: "pay-2", amountPaise: -5 },
    });
    const { applied, skipped } = applyRemoteRecords(w, [
      paymentRecord(1),
      bad,
    ]);
    expect(applied).toEqual([]);
    expect(skipped).toEqual(["pay-1", "pay-2"]);
    expect(w.khataPayments).toHaveLength(1);
  });

  it("afterMutation queues the payment on a khataPayment action", async () => {
    const w = sampleWorkspace();
    const next: Workspace = { ...w, khataPayments: [payment] };
    const { store } = memoryRecordSyncStore();
    await afterMutation(
      "khataPayment",
      { payment },
      w,
      next,
      store,
      (async () => {
        throw new Error("offline");
      }) as typeof fetch,
    );
    expect(loadOutbox(store)).toEqual([
      { id: "pay-1", kind: "payment", number: "", data: payment, deleted: false },
    ]);
  });
});
