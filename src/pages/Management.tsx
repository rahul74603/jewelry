import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Save,
  Plus,
  Trash2,
  Store,
  Upload,
  ReceiptText,
  ShieldCheck,
  Download,
  BarChart3,
  ArrowUpRight,
  Check,
  CreditCard,
  SlidersHorizontal,
  Image as ImageIcon,
  ArrowRight,
  CloudDownload,
  MessageCircle,
  BellRing,
  BatteryCharging,
  RefreshCw,
  Copy,
} from "lucide-react";
import { useShop, useToast } from "../lib/store";
import { rupee, cash, err, day } from "../lib/format";
import {
  profileSchema,
  stableJson,
  type BillTemplate,
  type Profile,
} from "../../functions/src/core/model";
import { indiaDay, saleInvoices } from "../../functions/src/core/billing";
import {
  PageHead,
  Field,
  Problem,
  Select,
  Records,
  Empty,
  GemMark,
  Modal,
} from "../components/ui";
import { markSaved } from "../lib/navigation";
import {
  createBackup,
  parseBackup,
  shareBackupFile,
  downloadBackupToDevice,
  loadLastBackupAt,
  loadBackupHistory,
  loadBackupPreferences,
  saveBackupPreferences,
  markBackupDone,
  BACKUP_FOLDER,
  type BackupFile,
  type BackupHistoryEntry,
  type BackupPreferences,
  type BackupDestination,
} from "../lib/backup";
import {
  autoBackupFailureText,
  cancelAutoBackup,
  isAutoBackupSupported,
  loadAutoBackupStatus,
  openAutoBackupAlarmSettings,
  prepareAutoBackup,
  runAutoBackupNow,
  scheduleAutoBackup,
  type AutoBackupStatus,
} from "../lib/autoBackup";
import { fetchLatestServerBackup, getServerBackupStatus } from "../lib/serverBackup";
import {
  loadLastSyncAt,
  loadShopId,
  loadSyncReason,
  syncFailureText,
} from "../lib/recordSync";
import {
  accountDocuments,
  allocations,
} from "../../functions/src/core/documents";
import {
  isAutoSmsSupported,
  loadAutoSmsSettings,
  saveAutoSmsSettings,
  prepareAutoSms,
  cancelAutoSms,
  checkSmsPermission,
  requestSmsPermission,
  sendTestSms,
  loadSentLog,
  loadAutoSmsStatus,
  openBatteryOptimizationSettings,
  openExactAlarmSettings,
  smsFailureText,
  type AutoSmsSettings,
  type AutoSmsStatus,
  type SmsSentEntry,
} from "../lib/autoSms";
import { InvoiceTable } from "./Dashboard";
import { getDeviceId } from "../lib/offlineActivation";
import { demoSampleRecords } from "../lib/demo";

/** Build version baked in by CI (VITE_APP_VERSION=1.0.<run number>);
 * "dev" for local builds without the variable. Shown at the bottom of
 * Settings so the shopkeeper can see which build is installed. */
const APP_VERSION = import.meta.env.VITE_APP_VERSION || "dev";

function downloadCsv(rows: (string | number)[][]) {
  const cell = (v: string | number) =>
    '"' +
    String(
      typeof v === "string" && /^[=+@\-\t\r]/.test(v) ? "'" + v : v,
    ).replaceAll('"', '""') +
    '"';
  const blob = new Blob(
    ["\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n")],
    { type: "text/csv;charset=utf-8;" },
  );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `sales-${indiaDay(Date.now())}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
export function Reports() {
  const { data, demo } = useShop(),
    [days, D] = useState(30),
    [tab, T] = useState("Metal-wise sales");
  const bills = saleInvoices(data).filter(
    (b) => indiaDay(b.issuedAt) >= indiaDay(Date.now() - (days - 1) * 86400000),
  );
  const receipts = accountDocuments(data).filter(
    (b) => indiaDay(b.issuedAt) >= indiaDay(Date.now() - (days - 1) * 86400000),
  );
  const total = bills.reduce((s, b) => s + b.totalPaise, 0),
    net = bills.reduce((s, b) => s + b.subtotalPaise, 0),
    cost = bills.reduce(
      (s, b) => s + b.lines.reduce((a, l) => a + l.costPaise, 0),
      0,
    ),
    paid = receipts.reduce((s, b) => s + b.paidPaise, 0);
  const metals = new Map<
    string,
    { id: string; pieces: number; net: number; sales: number }
  >();
  bills.forEach((b) =>
    b.lines.forEach((l) => {
      const row = metals.get(l.metal) ?? {
        id: l.metal,
        pieces: 0,
        net: 0,
        sales: 0,
      };
      row.pieces += l.quantity;
      row.net += l.net;
      row.sales += l.taxablePaise;
      metals.set(l.metal, row);
    }),
  );
  const modes = ["Cash", "UPI", "Bank", "Card", "Other"].map((m) => ({
    id: m,
    amount: receipts
      .flatMap((b) => allocations(b.input))
      .filter((t) => t.mode === m)
      .reduce((s, t) => s + t.amountPaise, 0),
  }));
  return (
    <>
      <PageHead
        eyebrow="BUSINESS INTELLIGENCE"
        title="Reports"
        subtitle="Sales and collections from posted, non-void invoices."
      >
        <Select
          aria-label="Report period"
          value={days}
          onChange={(e) => D(+e.target.value)}
        >
          <option value="1">Today</option>
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
          <option value="365">Last 365 days</option>
        </Select>
        <button
          className="btn primary"
          onClick={() =>
            downloadCsv([
              [
                demo ? "SAMPLE WORKSPACE" : "Sales report",
                data.profile.shopName,
              ],
              [
                "Invoice",
                "Date",
                "Customer",
                "Net sales INR",
                "GST INR",
                "Total INR",
                "Paid INR",
                "Balance INR",
                "Payment mode",
              ],
              ...bills.map((b) => [
                b.number,
                b.issuedAt,
                b.customer?.name ?? "Walk-in",
                b.subtotalPaise / 100,
                b.taxPaise / 100,
                b.totalPaise / 100,
                b.paidPaise / 100,
                b.balancePaise / 100,
                allocations(b.input)
                  .map((t) => `${t.mode}: ${t.amountPaise / 100}`)
                  .join("; "),
              ]),
            ])
          }
        >
          <Download size={16} />
          Export CSV
        </button>
      </PageHead>
      <div className="stat-strip">
        <div>
          <small>Gross bill value</small>
          <strong>{rupee(total)}</strong>
        </div>
        <div>
          <small>Collections</small>
          <strong>{rupee(paid)}</strong>
        </div>
        <div>
          <small>Cost of goods sold</small>
          <strong>{rupee(cost)}</strong>
        </div>
        <div>
          <small>Gross profit</small>
          <strong>{rupee(net - cost)}</strong>
        </div>
      </div>
      <div className="info-box subtle">
        <BarChart3 size={20} />
        <p>
          Gross profit is net sales before tax minus recorded item costs.
          Operating expenses are not included.
        </p>
      </div>
      <div className="tabs">
        {["Metal-wise sales", "Payment distribution"].map((t) => (
          <button
            key={t}
            onClick={() => T(t)}
            className={t === tab ? "on" : ""}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === "Metal-wise sales" ? (
        <Records
          items={[...metals.values()]}
          search={(r) => r.id}
          placeholder="Search metal…"
          columns={[
            {
              label: "Metal",
              value: (r) => <strong>{r.id}</strong>,
              sort: (r) => r.id,
            },
            {
              label: "Pieces sold",
              value: (r) => r.pieces,
              sort: (r) => r.pieces,
            },
            {
              label: "Net weight",
              value: (r) => r.net.toFixed(3) + " g",
              sort: (r) => r.net,
            },
            {
              label: "Net sales",
              value: (r) => rupee(r.sales, 2),
              sort: (r) => r.sales,
              align: "right",
            },
          ]}
        />
      ) : (
        <section className="panel payment-chart">
          <h2>Collections by payment mode</h2>
          {modes.map((m, i) => (
            <div className="pay-bar" key={m.id}>
              <span>{m.id}</span>
              <div>
                <i
                  style={{
                    width: `${paid ? (100 * m.amount) / paid : 0}%`,
                    background: [
                      "#396151",
                      "#bb9c58",
                      "#889b88",
                      "#98a7b4",
                      "#ccc6ba",
                    ][i],
                  }}
                />
              </div>
              <strong>{rupee(m.amount)}</strong>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
async function readLogo(file: File): Promise<string> {
  if (
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size > 4 * 1024 * 1024
  )
    throw Error("Choose a PNG, JPEG or WebP smaller than 4 MB.");
  const image = await createImageBitmap(file);
  const c = document.createElement("canvas"),
    scale = Math.min(1, 220 / Math.max(image.width, image.height));
  c.width = Math.max(1, Math.round(image.width * scale));
  c.height = Math.max(1, Math.round(image.height * scale));
  const ctx = c.getContext("2d");
  if (!ctx) throw Error("Image processing unavailable.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(image, 0, 0, c.width, c.height);
  image.close();
  return c.toDataURL("image/jpeg", 0.86);
}
/**
 * Backup & Restore (Settings). One tap saves the shop's whole data as
 * a single yearly file (Documents/AurumBackup/aurum-backup-<shop>-<YYYY>.json),
 * overwritten in place every day. Restore picks a file, validates it
 * (format, version, SHA-256 checksum, counts), asks once, then applies
 * it with perform("restore") — the whole workspace is replaced. The
 * same file is also uploaded to our own automatic cloud backup (no
 * Google Drive, no folder pick, no setup — Drive backup was removed
 * in v1.0.52) and can be restored from there with "Cloud backup se
 * restore". No Gmail backup; WhatsApp is a manual pick on the Share
 * sheet.
 */
function BackupRestoreSection() {
  const { data, perform } = useShop(),
    notify = useToast(),
    [prefs, setPrefs] = useState<BackupPreferences>(() =>
      loadBackupPreferences(),
    ),
    [lastBackup, setLastBackup] = useState<string | null>(() =>
      loadLastBackupAt(),
    ),
    [history, setHistory] = useState<BackupHistoryEntry[]>(() =>
      loadBackupHistory(),
    ),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [preview, setPreview] = useState<BackupFile | null>(null),
    [confirmRestore, setConfirmRestore] = useState(false),
    // server cloud backup status (no Drive, no folder pick) — refreshed
    // when this section opens.
    [serverBackupStatus, setServerBackupStatus] = useState(() => getServerBackupStatus()),
    // record sync status (PC + mobile one shop) — same refresh point.
    [syncShop, setSyncShop] = useState<string | null>(() => loadShopId()),
    [syncLast, setSyncLast] = useState<string | null>(() => loadLastSyncAt()),
    [syncReason, setSyncReason] = useState<string | null>(() => loadSyncReason()),
    [autoStatus, setAutoStatus] = useState<AutoBackupStatus | null>(null),
    [autoBusy, setAutoBusy] = useState(false);
  const autoSupported = isAutoBackupSupported();
  const refreshAutoStatus = async () => {
    if (!autoSupported) return;
    setAutoStatus(await loadAutoBackupStatus());
  };
  // On opening Settings, show the last 02:00 run (if any).
  useEffect(() => {
    void refreshAutoStatus();
    setServerBackupStatus(getServerBackupStatus());
    setSyncShop(loadShopId());
    setSyncLast(loadLastSyncAt());
    setSyncReason(loadSyncReason());
  }, []);
  /**
   * Automatic 02:00 AM backup toggle (default OFF). Turning it ON
   * schedules the native 02:00 trigger and hands it a fresh
   * snapshot; turning it OFF cancels the trigger. The exact-alarm
   * permission is only ever offered from here — never on app launch.
   */
  const toggleAutoBackup = async (next: boolean) => {
    setError("");
    if (!autoSupported) return;
    setAutoBusy(true);
    try {
      if (next) {
        const nextPrefs = { ...prefs, autoBackup: true };
        setPrefs(nextPrefs);
        saveBackupPreferences(nextPrefs);
        const scheduled = await scheduleAutoBackup();
        await prepareAutoBackup(data);
        await refreshAutoStatus();
        notify(
          scheduled
            ? scheduled.mode === "exact"
              ? "Automatic backup ON — roz raat 2 baje backup hoga (phone + cloud)."
              : "Automatic backup ON — roz raat 2 baje ke aas-paas backup hoga (phone + cloud; exact alarm ki permission nahi hai)."
            : "Automatic backup ON — agali baar app khulne par schedule hoga.",
        );
      } else {
        const nextPrefs = { ...prefs, autoBackup: false };
        setPrefs(nextPrefs);
        saveBackupPreferences(nextPrefs);
        await cancelAutoBackup();
        await refreshAutoStatus();
        notify("Automatic backup OFF — ab raat ko backup nahi hoga.");
      }
    } catch (e) {
      setError(err(e));
    } finally {
      setAutoBusy(false);
    }
  };
  /** Run the 02:00 worker right now, to prove it works without waiting till night. */
  const testAutoBackup = async () => {
    setError("");
    setAutoBusy(true);
    try {
      await prepareAutoBackup(data);
      const started = await runAutoBackupNow();
      if (started) {
        notify(
          "Automatic backup abhi chal raha hai — thodi der me Refresh se status check karen.",
        );
      } else {
        setError("Automatic backup abhi start nahi hua — dobara try karen.");
      }
    } catch (e) {
      setError(err(e));
    } finally {
      setAutoBusy(false);
    }
  };
  const doExport = async () => {
    setBusy(true);
    setError("");
    try {
      const file = await createBackup(data);
      let toast: string;
      if (prefs.destination === "share") {
        const how = await shareBackupFile(file);
        toast =
          how === "shared"
            ? "Backup shared — pick WhatsApp or Drive from the share sheet."
            : "Backup downloaded.";
      } else {
        const saved = await downloadBackupToDevice(file);
        toast =
          saved.method === "device-folder"
            ? `Backup saved — ${saved.location}. Same file, updated every day.`
            : saved.method === "shared"
              ? "Could not write to the AurumBackup folder — backup shared instead. Pick WhatsApp or Drive from the share sheet."
              : "Could not write to the AurumBackup folder — backup downloaded instead.";
      }
      setHistory(markBackupDone(file));
      setLastBackup(file.createdAt);
      notify(toast);
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(false);
    }
  };
  /**
   * Restore from the server cloud backup (no Drive, no folder pick).
   * Fetches this phone's latest cloud backup, validates it with the
   * same parseBackup() as every other restore path, then hands it to
   * the existing preview / confirm UI and doRestore() — no restore
   * logic is duplicated here.
   */
  const restoreFromServerBackup = async () => {
    setBusy(true);
    setError("");
    setPreview(null);
    try {
      const id = await getDeviceId();
      const got = await fetchLatestServerBackup(id);
      if (!got.found) {
        if (got.reason === "not-found")
          setError("Cloud par koi backup nahi mila");
        else if (got.reason === "blocked")
          setError(
            "Is phone ka cloud backup blocked hai — Ajay se baat karen",
          );
        else
          setError(
            "Cloud backup abhi nahi mila — internet check karke dobara try karen",
          );
        return;
      }
      const result = await parseBackup(got.text);
      if (!result.valid) {
        setError(result.errors.join(" "));
        return;
      }
      setPreview(result.file);
      setConfirmRestore(true);
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(false);
    }
  };
  const doRestore = async () => {
    if (!preview) return;
    setBusy(true);
    setError("");
    try {
      // The file already passed parseBackup() (format, version, checksum,
      // counts) before the preview was shown; the restore hook re-parses
      // it once more, so a bad file can never wipe the workspace.
      await perform("restore", preview.data);
      const counts = preview.counts;
      setPreview(null);
      setConfirmRestore(false);
      notify(
        `Restored — ${counts.products} products, ${counts.customers} customers, ${counts.rates} rates, ${counts.invoices} invoices, ${counts.drafts} drafts, ${counts.loans ?? 0} girvi / EMI records.`,
      );
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel settings-panel">
      <div className="section-kicker">
        <i />
        BACKUP &amp; RESTORE
      </div>
      <h2>Backup &amp; restore</h2>
      <p className="muted">
        One tap saves all your shop data as a single file in the
        Documents/{BACKUP_FOLDER} folder on this phone — one file per year
        (aurum-backup-&lt;shop&gt;-&lt;year&gt;.json), overwritten every day,
        so there is always one current file and old years stay separate.
        Backup runs daily when you open the app — or automatically every
        night at 2:00 AM when the toggle below is ON. Your shop
        details live in “Shop profile” above; the backup includes them.
        No Gmail backup. The same file is also uploaded to our own
        automatic cloud backup, so your data survives a lost or reset
        phone — no setup needed.
      </p>
      <div className="form-grid">
        <label className="check-line full">
          <input
            type="checkbox"
            checked={prefs.autoReminder}
            onChange={(e) => {
              const next = { ...prefs, autoReminder: e.target.checked };
              setPrefs(next);
              saveBackupPreferences(next);
            }}
          />
          Remind me daily on opening the app when today’s backup is pending
        </label>
        <Field label="Backup now saves to" full>
          <Select
            value={prefs.destination}
            onChange={(e) => {
              const next = {
                ...prefs,
                destination: e.target.value as BackupDestination,
              };
              setPrefs(next);
              saveBackupPreferences(next);
            }}
          >
            <option value="download">Download to this phone (Documents/{BACKUP_FOLDER})</option>
            <option value="share">Share sheet (send to WhatsApp / Drive yourself)</option>
          </Select>
        </Field>
      </div>
      <p className="muted">
        Last backup:{" "}
        {lastBackup ? day(new Date(lastBackup).getTime()) : "never yet"}
      </p>
      <div className="settings-actions">
        <span>
          {history.length
            ? `${history.length} yearly backup file${history.length > 1 ? "s" : ""} kept (one per year)`
            : "No backups yet."}
        </span>
        <button className="btn primary" disabled={busy} onClick={() => void doExport()}>
          <Download size={15} />
          {busy ? "Preparing…" : "Backup now"}
        </button>
      </div>
      {history.length > 0 && (
        <ul className="muted">
          {history.map((h) => (
            <li key={h.createdAt}>
              {day(new Date(h.createdAt).getTime())} · {h.filename} ·{" "}
              {h.counts.products} products, {h.counts.customers} customers,{" "}
              {h.counts.invoices} invoices
            </li>
          ))}
        </ul>
      )}
      <h3 className="spaced">Automatic backup every night at 2:00 AM</h3>
      <p className="muted">
        Roz raat 2 baje backup apne aap hoga — wahi yearly file, phone
        ke Documents/{BACKUP_FOLDER} folder me, aur cloud par bhi.
        App khula hona zaroori nahi — phone on hona chahiye.
      </p>
      {!autoSupported && (
        <p className="muted">
          Automatic backup sirf Android app me kaam karta hai — web
          build me nahi.
        </p>
      )}
      <label className="check-line full">
        <input
          type="checkbox"
          checked={prefs.autoBackup}
          disabled={autoBusy || !autoSupported}
          onChange={(e) => void toggleAutoBackup(e.target.checked)}
        />
        Roz raat 2:00 baje automatic backup
      </label>
      <p className="muted">
        2:00 sharp ki guarantee nahi hai — exact alarm mile to 2:00
        baje hoga, warna raat ke aas-paas (Doze / battery saving ki
        wajah se shift ho sakta hai). Kuch phones (Infinix, Xiaomi)
        battery saving me background kaam rok dete hain — app ko
        battery optimization se bahar rakhen aur autostart allow
        karen. Agar raat ko phone band ho ya backup fail ho jaye, to
        agle din raat 2 baje phir try hoga — aur subah app kholte hi
        sidebar wala reminder bata dega agar aaj ka backup pending
        hai.
      </p>
      {prefs.autoBackup && autoStatus && (
        <p className="muted">
          Status:{" "}
          {autoStatus.mode === "exact"
            ? "2:00 baje exact alarm se chalega"
            : autoStatus.mode === "periodic"
              ? "2:00 ke aas-paas chalega (exact alarm ki permission nahi hai)"
              : "schedule nahi hua — app dobara kholen"}
          {autoStatus.lastRunAt ? (
            <>
              {" · "}
              Last automatic backup:{" "}
              {day(new Date(autoStatus.lastRunAt).getTime())}{" "}
              {timeOf(autoStatus.lastRunAt)}
              {autoStatus.lastStatus === "success"
                ? " · Backup ho gaya"
                : autoStatus.lastStatus === "failed"
                  ? ` · Failed — ${autoBackupFailureText(autoStatus.lastError)}`
                  : " · No backup yet — open the app once"}
            </>
          ) : (
            " · Abhi tak koi automatic backup nahi hua."
          )}
        </p>
      )}
      {prefs.autoBackup && autoStatus?.mode === "periodic" && (
        <div className="settings-actions">
          <span>
            2:00 sharp ke liye phone ko exact alarm allow karna hoga.
          </span>
          <button
            className="btn outline"
            disabled={autoBusy}
            onClick={() => void openAutoBackupAlarmSettings()}
          >
            <BellRing size={15} />
            Alarms &amp; reminders allow karen
          </button>
        </div>
      )}
      {prefs.autoBackup && (
        <div className="settings-actions">
          <span>
            Test karen — worker abhi backup karke dikhayega, raat ka
            wait nahi karna.
          </span>
          <button
            className="btn outline"
            disabled={autoBusy || !autoSupported}
            onClick={() => void testAutoBackup()}
          >
            Test now
          </button>
          <button
            className="btn outline"
            disabled={autoBusy || !autoSupported}
            onClick={() => void refreshAutoStatus()}
          >
            <RefreshCw size={15} />
            Refresh
          </button>
        </div>
      )}
      {serverBackupStatus.status !== "never" && (
        <p className="muted">
          Cloud backup:{" "}
          {serverBackupStatus.status === "ok"
            ? serverBackupStatus.lastUploadAt
              ? `last cloud upload ${day(new Date(serverBackupStatus.lastUploadAt).getTime())}`
              : "uploaded"
            : "Cloud backup pending — agle app open par dobara try hoga"}
        </p>
      )}
      <p className="muted">
        PC + mobile sync:{" "}
        {syncShop
          ? syncLast
            ? `judaa hua — last sync ${day(new Date(syncLast).getTime())}`
            : "judaa hua — abhi tak sync nahi hua"
          : "abhi juda nahi hai — Master app se PC jodo"}
        {syncShop && syncReason ? ` (${syncFailureText(syncReason)})` : ""}
      </p>
      <h3 className="spaced">Restore from a backup file</h3>
      <p className="muted">
        Choose a backup file from this phone (or one received on WhatsApp /
        Drive). It is checked first — format, version and checksum — then
        your current data on this phone is replaced by the backup.
      </p>
      <label className="text-link upload-label">
        <Upload size={13} />
        Choose backup file
        <input
          type="file"
          accept="application/json,.json"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            setError("");
            setPreview(null);
            try {
              const result = await parseBackup(await file.text());
              if (!result.valid) {
                setError(result.errors.join(" "));
                return;
              }
              setPreview(result.file);
            } catch (e) {
              setError(err(e));
            }
            e.target.value = "";
          }}
        />
      </label>
      <button
        className="btn outline"
        disabled={busy}
        onClick={() => void restoreFromServerBackup()}
      >
        <CloudDownload size={15} />
        Cloud backup se restore
      </button>
      {preview && (
        <div className="info-box">
          <ShieldCheck size={20} />
          <p>
            Backup looks valid: <b>{preview.shopName}</b>,{" "}
            {day(new Date(preview.createdAt).getTime())} —{" "}
            {preview.counts.products} products, {preview.counts.customers}{" "}
            customers, {preview.counts.rates} rates, {preview.counts.invoices}{" "}
            invoices, {preview.counts.drafts} drafts,{" "}
            {preview.counts.loans ?? 0} girvi / EMI records.
          </p>
        </div>
      )}
      {preview && (
        <div className="settings-actions">
          <span>
            Restoring replaces the data on this phone with the backup.
          </span>
          <button
            className="btn primary"
            disabled={busy}
            onClick={() => setConfirmRestore(true)}
          >
            <Upload size={15} />
            Restore this backup
          </button>
        </div>
      )}
      <Modal
        open={confirmRestore && !!preview}
        onClose={() => setConfirmRestore(false)}
        title="Restore this backup?"
        description="Your current products, customers, rates, bills and drafts on this phone will be replaced by the backup file. This cannot be undone — make a fresh backup first if you are unsure."
      >
        {preview && (
          <>
            <p className="muted">
              <b>{preview.shopName}</b>,{" "}
              {day(new Date(preview.createdAt).getTime())} —{" "}
              {preview.counts.products} products, {preview.counts.customers}{" "}
              customers, {preview.counts.rates} rates,{" "}
              {preview.counts.invoices} invoices, {preview.counts.drafts}{" "}
              drafts, {preview.counts.loans ?? 0} girvi / EMI records.
            </p>
            <div className="settings-actions">
              <button
                className="btn outline"
                disabled={busy}
                onClick={() => setConfirmRestore(false)}
              >
                Cancel
              </button>
              <button
                className="btn primary"
                disabled={busy}
                onClick={() => void doRestore()}
              >
                {busy ? "Restoring…" : "Yes, restore"}
              </button>
            </div>
          </>
        )}
      </Modal>
      <Problem message={error} />
    </section>
  );
}
const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });

/**
 * Automatic SMS reminders (Settings). Toggle default OFF. Turning it
 * on asks for the SMS runtime permission — only here, never on app
 * launch — then hands today's due list to the native scheduler,
 * which sends it at 10:00 AM from the shopkeeper's own SIM. The
 * sent log below shows what actually went out, and what failed with
 * a retry pending.
 */
function AutoSmsSection() {
  const { data } = useShop(),
    notify = useToast(),
    [settings, setSettings] = useState<AutoSmsSettings>(() =>
      loadAutoSmsSettings(),
    ),
    [status, setStatus] = useState<AutoSmsStatus | null>(null),
    [log, setLog] = useState<SmsSentEntry[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const supported = isAutoSmsSupported();
  const refresh = async () => {
    if (!supported) return;
    setStatus(await loadAutoSmsStatus());
    setLog(await loadSentLog());
  };
  useEffect(() => {
    if (!isAutoSmsSupported()) return;
    void (async () => {
      setStatus(await loadAutoSmsStatus());
      setLog(await loadSentLog());
    })();
  }, []);
  const toggle = async (next: boolean) => {
    setError("");
    if (!supported) return;
    setBusy(true);
    try {
      if (next) {
        const already = await checkSmsPermission();
        const granted = already.granted
          ? true
          : (await requestSmsPermission()).granted;
        if (!granted) {
          setError(
            "SMS permission nahi mili — phone ki Settings → Apps → Aurum → Permissions me SMS allow karen, phir dobara try karen.",
          );
          return;
        }
        saveAutoSmsSettings({ enabled: true });
        setSettings({ enabled: true });
        const prepared = await prepareAutoSms(data);
        await refresh();
        notify(
          prepared.prepared
            ? `Automatic SMS reminder ON — roz subah 10 baje ${prepared.count} due customers ko SMS jayega.`
            : "Automatic SMS reminder ON — agali baar app khulne par schedule hoga.",
        );
      } else {
        saveAutoSmsSettings({ enabled: false });
        setSettings({ enabled: false });
        await cancelAutoSms();
        await refresh();
        notify("Automatic SMS reminder OFF — ab subah SMS nahi jayega.");
      }
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(false);
    }
  };
  const testSms = async () => {
    setError("");
    setBusy(true);
    try {
      const sent = await sendTestSms(data.profile.mobile, data.profile.shopName);
      if (sent) {
        await refresh();
        notify("Test SMS bhej diya — apne phone par check karen.");
      } else {
        setError(
          "Test SMS nahi gaya — SMS permission ya mobile number check karen.",
        );
      }
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel settings-panel">
      <div className="section-kicker">
        <i />
        AUTOMATIC SMS REMINDERS
      </div>
      <h2>Roz subah 10 baje automatic SMS</h2>
      <p className="muted">
        Due girvi / EMI records ke customers ko roz subah 10 baje SMS
        jayega — wahi message jo Girvi &amp; EMI page par banta hai
        (bakaya + baki mahine ka byaj + kul). SMS aapke phone ke SIM /
        plan se jayega — unlimited pack me usually free. Har record ko
        ek din me ek hi SMS. SMS ko internet nahi, mobile signal
        chahiye.
      </p>
      {!supported && (
        <p className="muted">
          Automatic SMS sirf Android app me kaam karta hai — web build
          me nahi.
        </p>
      )}
      <label className="check-line full">
        <input
          type="checkbox"
          checked={settings.enabled}
          disabled={busy || !supported}
          onChange={(e) => void toggle(e.target.checked)}
        />
        Roz subah 10 baje automatic SMS reminder
      </label>
      <p className="muted">
        10:00 sharp ki guarantee nahi hai — exact alarm mile to 10:00
        baje jayega, warna subah ke aas-paas (Doze / battery saving ki
        wajah se shift ho sakta hai). Kuch phones (Infinix, Xiaomi)
        battery saving me background kaam rok dete hain — app ko
        battery optimization se bahar rakhen aur autostart allow karen.
        Agar 10 baje signal na ho ya phone band ho, to SMS lose nahi
        hota: thodi der me dobara try hota hai, aur jo reh gaya wo
        agle din subah 10 baje phir jayega — record due rehta hai jab
        tak payment na ho, reminder roz repeat hota hai, mahine me ek
        baar nahi.
      </p>
      {settings.enabled && status && (
        <p className="muted">
          Status:{" "}
          {status.smsGranted
            ? "SMS permission mili hui"
            : "SMS permission nahi hai — dobara allow karen"}
          {" · "}
          {status.mode === "exact"
            ? "10:00 baje exact alarm se chalega"
            : status.mode === "periodic"
              ? "10:00 ke aas-paas chalega (exact alarm ki permission nahi hai)"
              : "schedule nahi hua — app dobara kholen"}
        </p>
      )}
      {settings.enabled && status?.mode === "periodic" && (
        <div className="settings-actions">
          <span>
            10:00 sharp ke liye phone ko exact alarm allow karna hoga.
          </span>
          <button
            className="btn outline"
            disabled={busy}
            onClick={() => void openExactAlarmSettings()}
          >
            <BellRing size={15} />
            Alarms &amp; reminders allow karen
          </button>
        </div>
      )}
      <div className="settings-actions">
        <span>
          {data.profile.mobile
            ? `Test SMS dukaan ke number (${data.profile.mobile}) par jayega.`
            : "Test SMS ke liye pehle Shop profile me apna mobile number dalen."}
        </span>
        <button
          className="btn outline"
          disabled={busy || !supported || !data.profile.mobile}
          onClick={() => void testSms()}
        >
          <MessageCircle size={15} />
          Test SMS bhejen
        </button>
        <button
          className="btn outline"
          disabled={busy || !supported}
          onClick={() => void openBatteryOptimizationSettings()}
        >
          <BatteryCharging size={15} />
          Battery optimization se bahar rakhen
        </button>
      </div>
      <h3 className="spaced">Bheje gaye SMS (sent log)</h3>
      {log.length === 0 ? (
        <p className="muted">Abhi tak koi SMS nahi bheja gaya.</p>
      ) : (
        <div className="pick-list">
          {log.slice(0, 10).map((e) => (
            <div
              key={`${e.sendId ?? e.sentAt}-${e.loanId}`}
              className="kv-row"
            >
              <span>
                <strong>{e.customerName}</strong> · {e.phone}
                <small>
                  {" "}
                  · {day(new Date(e.sentAt).getTime())} {timeOf(e.sentAt)}
                </small>
              </span>
              <b>
                {e.status === "sent"
                  ? "✓ sent"
                  : e.status === "sending"
                    ? "… sending"
                    : `✗ failed — ${smsFailureText(e.reason)}${e.retryPending ? " · retry pending" : ""}`}
              </b>
            </div>
          ))}
        </div>
      )}
      <div className="settings-actions">
        <span>Log native side se aata hai — bheja gaya SMS hi dikhta hai.</span>
        <button
          className="btn outline"
          disabled={busy || !supported}
          onClick={() => void refresh()}
        >
          <RefreshCw size={15} />
          Refresh
        </button>
      </div>
      <Problem message={error} />
    </section>
  );
}
/**
 * Demo data (Settings). One tap fills a fresh/empty workspace with
 * just enough to make the first bill immediately — a Gold 22K rate, a
 * Silver 925 rate, one sample 22K ring and one demo customer. Only
 * the records that are not already present are added, so pressing it
 * twice never duplicates anything. Real shop data is never touched.
 */
function DemoDataSection() {
  const { data, perform } = useShop(),
    notify = useToast(),
    [busy, setBusy] = useState(false),
    [error, E] = useState("");
  const sample = demoSampleRecords();
  const missing = {
    rates: sample.rates.filter(
      (r) =>
        !data.rates.some(
          (x) => x.metal === r.metal && x.purity === r.purity,
        ),
    ),
    products: sample.products.filter(
      (p) => !data.products.some((x) => x.sku === p.sku),
    ),
    customers: sample.customers.filter(
      (c) => !data.customers.some((x) => x.id === c.id),
    ),
  };
  const missingCount =
    missing.rates.length + missing.products.length + missing.customers.length;
  const fill = async () => {
    setBusy(true);
    E("");
    try {
      for (const r of missing.rates) await perform("rate", r);
      for (const p of missing.products) await perform("product", p);
      for (const c of missing.customers) await perform("customer", c);
      notify(
        `Demo data bhar diya — ${missing.rates.length} rate, ${missing.products.length} product, ${missing.customers.length} customer.`,
      );
    } catch (e) {
      E(err(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel settings-panel">
      <div className="section-kicker">
        <i />
        DEMO DATA
      </div>
      <h2>Demo data bharo — pehla bill turant banao</h2>
      <p className="muted">
        Khaali app par pehla bill banane ke liye taiyaar sample: Gold 22K
        ka rate, Silver 925 ka rate, ek 22K gold ring aur ek demo
        customer. Jo cheez pehle se hai wo dobara nahi bhari jayegi.
      </p>
      <div className="settings-actions">
        <span>
          {missingCount === 0
            ? "Demo data pehle se bhara hai."
            : `${missing.rates.length} rate · ${missing.products.length} product · ${missing.customers.length} customer bhare jayenge.`}
        </span>
        <button
          className="btn primary"
          disabled={busy || missingCount === 0}
          onClick={fill}
        >
          <Plus size={15} />
          Demo data bharo
        </button>
      </div>
      <Problem message={error} />
    </section>
  );
}
/**
 * Danger zone (Settings). "Start fresh" wipes every product,
 * customer, bill, draft, loan and rate on this phone and replaces
 * the workspace with an empty one — the shop profile (shop name,
 * bank details, tax rules…) is kept, so the shop does not need to
 * be set up again. A backup first is strongly advised, and the
 * confirm step needs an explicit checkbox, not just an OK tap.
 * The sample data that ships with a fresh install is cleared the
 * same way; until then the preview keeps its sample workspace.
 */
function DangerZoneSection() {
  const { data, perform } = useShop(),
    notify = useToast(),
    [confirming, C] = useState(false),
    [backedUp, B] = useState(false),
    [busy, setBusy] = useState(false),
    [error, E] = useState("");
  const counts = [
    data.products.length,
    data.customers.length,
    data.invoices.length,
    data.drafts.length,
    data.loans.length,
    data.rates.length,
  ].reduce((n, x) => n + x, 0);
  const clear = async () => {
    setBusy(true);
    E("");
    try {
      await perform("clearWorkspace", {});
      C(false);
      B(false);
      notify("Fresh start — all records cleared. Shop details kept.");
    } catch (e) {
      E(err(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel settings-panel">
      <div className="section-kicker">
        <i />
        DANGER ZONE
      </div>
      <h2>Start fresh — clear all data</h2>
      <p className="muted">
        Deletes every product, customer, bill, draft, girvi / EMI
        record and metal rate on this phone ({counts} records). Your
        shop details — name, bank details, tax rules — stay as they
        are. This cannot be undone.
      </p>
      <p className="muted">
        Make a backup first (Backup &amp; restore above) if you may
        ever need this data back.
      </p>
      <div className="settings-actions">
        <span>
          {counts === 0
            ? "Nothing to clear — this workspace is already empty."
            : "Sample data included — clearing removes it too."}
        </span>
        <button
          className="btn danger"
          disabled={busy || counts === 0}
          onClick={() => C(true)}
        >
          <Trash2 size={15} />
          Start fresh — clear all data
        </button>
      </div>
      <Problem message={error} />
      <Modal
        open={confirming}
        onClose={() => C(false)}
        title="Delete everything on this phone?"
      >
        <p className="muted">
          All {counts} records — products, customers, bills, drafts,
          girvi / EMI records and metal rates — will be permanently
          deleted. Only the shop profile stays. A backup made before
          this can still restore them.
        </p>
        <label className="check-line full">
          <input
            type="checkbox"
            checked={backedUp}
            onChange={(e) => B(e.target.checked)}
          />
          I have made a backup (or I do not need this data), and I
          understand this cannot be undone.
        </label>
        <div className="modal-actions">
          <button
            className="btn danger"
            disabled={busy || !backedUp}
            onClick={() => void clear()}
          >
            {busy ? "Clearing…" : "Yes, delete everything"}
          </button>
        </div>
      </Modal>
    </section>
  );
}
/** Bill designs — 6 structurally different layouts (not just colour).
 * Ids are the v1.0.69 ids so saved choices keep working; each id now
 * renders its layout in invoice.css under [data-layout]. The picker
 * shows a miniature full bill so the shopkeeper sees the layout. */
const BILL_TEMPLATE_OPTIONS: {
  id: BillTemplate;
  name: string;
  layout: string;
  colors: [string, string, string];
  ink: string;
}[] = [
  { id: "classic", name: "Classic Table", layout: "classic", colors: ["#e99547", "#f3b860", "#f8d892"], ink: "#43250f" },
  { id: "emerald", name: "Modern Minimal", layout: "modern", colors: ["#0b5c43", "#12805c", "#2ea37c"], ink: "#ffffff" },
  { id: "royal", name: "Compact Counter", layout: "compact", colors: ["#1d2f7a", "#2b4acb", "#5b7de0"], ink: "#ffffff" },
  { id: "maroon", name: "Traditional Border", layout: "traditional", colors: ["#5e0f27", "#8c1d40", "#b23a5e"], ink: "#ffffff" },
  { id: "charcoal", name: "Premium Dark", layout: "premium", colors: ["#17191c", "#2b2e33", "#454a51"], ink: "#f5c86b" },
  { id: "rose", name: "Elegant Card", layout: "elegant", colors: ["#e58bab", "#f2b3c6", "#fadbe4"], ink: "#4a1226" },
];
/** Miniature full-bill preview: shop, customer, two items, total —
 * arranged the way that layout arranges the real bill. */
function TemplateMiniBill({
  t,
  shopName,
}: {
  t: (typeof BILL_TEMPLATE_OPTIONS)[number];
  shopName: string;
}) {
  const head = {
    background: `linear-gradient(105deg, ${t.colors[0]}, ${t.colors[1]}, ${t.colors[2]})`,
    color: t.ink,
  };
  return (
    <span className="mini-bill" data-layout={t.layout} aria-hidden="true">
      <span className="mini-head" style={head}>
        <b>{shopName || "Dukaan ka naam"}</b>
        <i>Bill INV-01001</i>
      </span>
      <span className="mini-meta">
        <span>Graahak: Priya</span>
        <span>15 Dec 2026</span>
      </span>
      <span className="mini-row">
        <span>Sona chain 22K · 10g</span>
        <b>₹72,000</b>
      </span>
      <span className="mini-row">
        <span>Chandi payal · 40g</span>
        <b>₹7,000</b>
      </span>
      <span className="mini-total" style={head}>
        <span>Grand total</span>
        <b>₹79,000</b>
      </span>
    </span>
  );
}
export function Settings() {
  const { data, perform, demo, license } = useShop(),
    notify = useToast(),
    [params, P] = useSearchParams();
  const setup = params.has("setup") && !data.profile.setupComplete;
  const [p, F] = useState<Profile>(() => structuredClone(data.profile)),
    [tab, T] = useState("Shop profile"),
    [busy, B] = useState(false),
    [error, E] = useState(""),
    [deviceId, setDeviceId] = useState(""),
    [deviceIdCopied, setDeviceIdCopied] = useState(false);
  // This phone's Device ID (hardware-backed fingerprint) — shown
  // read-only so the developer can check it later without locking
  // the app, e.g. to re-issue a key for this phone.
  useEffect(() => {
    let alive = true;
    void getDeviceId()
      .then((d) => {
        if (alive) setDeviceId(d);
      })
      .catch(() => {
        // Device ID unavailable: the line simply stays hidden.
      });
    return () => {
      alive = false;
    };
  }, []);
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => {
    E("");
    F((p) => ({ ...p, [k]: v }));
  };
  const tabs = ["Shop profile", "Billing & print", "Tax settings"];
  const save = async () => {
    B(true);
    E("");
    try {
      const parsed = profileSchema.parse({ ...p, setupComplete: true });
      if (
        new Set(parsed.taxes.map((t) => t.hsn + "-" + t.effective)).size !==
        parsed.taxes.length
      )
        throw Error("Each HSN can have only one rule per effective date.");
      await perform("profile", parsed);
      markSaved(document.querySelector(".settings-panel"));
      F(parsed);
      notify("Shop settings saved.");
      if (setup) P({}, { replace: true });
    } catch (e) {
      E(err(e));
    } finally {
      B(false);
    }
  };
  return (
    <>
      <PageHead
        eyebrow={setup ? "WELCOME TO YOUR WORKSPACE" : "CONFIGURATION"}
        title={setup ? "Set up your shop" : "Shop settings"}
        subtitle="Your identity, invoice preferences and effective tax configuration."
      />
      <div className="tabs">
        {tabs.map((t, i) => (
          <button
            key={t}
            className={t === tab ? "on" : ""}
            onClick={() => T(t)}
          >
            {setup ? `${i + 1}. ` : ""}
            {t}
          </button>
        ))}
      </div>
      <form
        className="panel settings-panel"
        data-unsaved={stableJson(p) !== stableJson(data.profile)}
        data-saving={busy}
        onSubmit={async (e) => {
          e.preventDefault();
          if (setup && tab !== "Tax settings") {
            T(tabs[tabs.indexOf(tab) + 1]);
            return;
          }
          await save();
        }}
      >
        <div className="section-kicker">
          <i />
          SHOP CONFIGURATION
        </div>
        <h2>{tab}</h2>
        {tab === "Shop profile" ? (
          <>
            <div className="logo-field">
              <span className="logo-preview">
                {p.logo ? (
                  <img src={p.logo} alt="Shop logo" />
                ) : (
                  <Store size={25} />
                )}
              </span>
              <div>
                <strong>Shop logo</strong>
                <p>Used on your workspace and new invoices.</p>
                <label className="text-link upload-label">
                  <Upload size={13} />
                  Upload logo
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={async (e) => {
                      if (e.target.files?.[0])
                        try {
                          set("logo", await readLogo(e.target.files[0]));
                        } catch (e) {
                          E(err(e));
                        }
                    }}
                  />
                </label>
                {p.logo && (
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => set("logo", "")}
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
            <div className="form-grid">
              {(
                [
                  ["shopName", "Shop name"],
                  ["ownerName", "Owner name"],
                  ["mobile", "Contact number"],
                  ["email", "Business email"],
                ] as const
              ).map(([k, l]) => (
                <Field key={k} label={l}>
                  <input
                    required={["shopName", "ownerName"].includes(k)}
                    value={p[k]}
                    onChange={(e) => set(k, e.target.value)}
                  />
                </Field>
              ))}
              <Field label="Address (include state & PIN code)" full>
                <textarea
                  rows={2}
                  value={p.address}
                  onChange={(e) => set("address", e.target.value)}
                />
              </Field>
              <Field
                label="Navigation language"
                hint="Form and invoice labels currently use English."
              >
                <Select
                  value={p.language}
                  onChange={(e) =>
                    set("language", e.target.value as "en" | "hi")
                  }
                >
                  <option value="en">English</option>
                  <option value="hi">हिन्दी</option>
                </Select>
              </Field>
              <Field label="Accounting currency">
                <input value="Indian Rupee (INR)" readOnly />
              </Field>
            </div>
          </>
        ) : tab === "Billing & print" ? (
          <div className="form-grid">
            <Field
              label="Invoice prefix"
              hint="Numbering is assigned at finalization."
            >
              <input
                value={p.prefix}
                pattern="[A-Z0-9\-]{1,12}"
                required
                onChange={(e) => set("prefix", e.target.value.toUpperCase())}
              />
            </Field>
            <Field label="Paper format">
              <Select
                value={p.format}
                onChange={(e) =>
                  set("format", e.target.value as Profile["format"])
                }
              >
                {["A4", "A5", "80mm", "58mm"].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </Select>
            </Field>
            <div className="full">
              <span className="bill-type-label">Bill design chuno</span>
              <div className="template-picker">
                {BILL_TEMPLATE_OPTIONS.map((t) => (
                  <button
                    type="button"
                    key={t.id}
                    className={
                      "template-card" +
                      ((p.billTemplate ?? "classic") === t.id ? " on" : "")
                    }
                    onClick={() => set("billTemplate", t.id)}
                  >
<TemplateMiniBill t={t} shopName={p.shopName} />
                    <span className="template-name">
                      {t.name}
                      {(p.billTemplate ?? "classic") === t.id ? " ✓" : ""}
                    </span>
                  </button>
                ))}
              </div>
              <p className="muted">
                Chuna hua design naye bill ke print, PDF aur share par
                lagega. Purane bill apne purane design me rahenge.
              </p>
            </div>
            <label className="check-line full">
              <input
                type="checkbox"
                checked={p.showNonGstBill === true}
                onChange={(e) => {
                  set("showNonGstBill", e.target.checked);
                  // Non-GST band matlab sirf GST bill — GST-registered
                  // apne aap ON, warna GST button grey reh jata tha.
                  if (!e.target.checked) set("gstRegistered", true);
                }}
              />
              Non-GST bill wala button dikhao (band karne par sirf GST
              bill banega, purane Non-GST bill waise hi rahenge)
            </label>
            {p.showNonGstBill !== true && (
              <Field label="GSTIN (GST bill ke liye jaruri)">
                <input
                  value={p.gstin}
                  required
                  onChange={(e) => set("gstin", e.target.value.toUpperCase())}
                />
              </Field>
            )}
            <label className="check-line full">
              <input
                type="checkbox"
                checked={!!p.showOwner}
                onChange={(e) => set("showOwner", e.target.checked)}
              />
              Print owner name
            </label>
            {(
              [
                ["invoiceFooter", "Thank-you message", 240],
                ["exchangePolicy", "Return / exchange policy", 600],
                ["invoiceTerms", "Invoice terms", 1000],
              ] as const
            ).map(([key, label, max]) => (
              <Field key={key} label={label} full>
                <textarea
                  rows={2}
                  maxLength={max}
                  value={
                    p[key] ??
                    (key === "invoiceFooter"
                      ? "Thank you for your business."
                      : "")
                  }
                  onChange={(e) => set(key, e.target.value)}
                />
              </Field>
            ))}
            <label className="check-line full">
              <input
                type="checkbox"
                checked={p.roundOff}
                onChange={(e) => set("roundOff", e.target.checked)}
              />
              Round grand total to nearest rupee
            </label>
            <h3 className="spaced">Bank details (printed on bills)</h3>
            <p className="muted">
              Optional — filled fields appear under the GSTIN on every
              bill, so customers can pay by bank transfer. Leave blank
              to hide them.
            </p>
            {(
              [
                ["bankName", "Bank name"],
                ["accountName", "Account holder name"],
                ["accountNumber", "Account number"],
                ["ifsc", "IFSC code"],
              ] as const
            ).map(([k, l]) => (
              <Field key={k} label={l}>
                <input
                  value={p[k] ?? ""}
                  onChange={(e) =>
                    set(
                      k,
                      k === "ifsc"
                        ? e.target.value.toUpperCase()
                        : e.target.value,
                    )
                  }
                />
              </Field>
            ))}
            <Field label="BIS licence number (optional)">
              <input
                value={p.bisLicence ?? ""}
                maxLength={40}
                onChange={(e) => set("bisLicence", e.target.value)}
              />
            </Field>
            <p className="muted">
              Dukaan BIS registered hai to licence number daalo — bill
              par right side chhapega. Khali chhodo to kuch nahi
              chhapega.
            </p>
            <div className="info-box full">
              <ReceiptText />
              <p>
                New invoices use these preferences. Already-issued bills retain
                their original branding, tax and rate snapshots.
              </p>
            </div>
          </div>
        ) : (
          <>
            <label className="check-line">
              <input
                type="checkbox"
                checked={p.gstRegistered}
                onChange={(e) => set("gstRegistered", e.target.checked)}
              />
              GST-registered business
            </label>
            {p.gstRegistered && (
              <Field label="GSTIN">
                <input
                  value={p.gstin}
                  required
                  onChange={(e) => set("gstin", e.target.value.toUpperCase())}
                />
              </Field>
            )}
            <h3 className="spaced">Effective tax rules</h3>
            <p className="muted">
              Configure rates for your product HSN codes with your tax adviser.
              No statutory rate is assumed.
            </p>
            {p.taxes.map((r, i) => (
              <div className="tax-rule" key={i}>
                {(["hsn", "effective", "percent"] as const).map((k) => (
                  <Field
                    key={k}
                    label={
                      k === "hsn"
                        ? "HSN"
                        : k === "effective"
                          ? "Effective date"
                          : "GST %"
                    }
                  >
                    <input
                      required
                      type={
                        k === "effective"
                          ? "date"
                          : k === "percent"
                            ? "number"
                            : "text"
                      }
                      step={k === "percent" ? 0.01 : undefined}
                      value={r[k]}
                      onChange={(e) =>
                        set(
                          "taxes",
                          p.taxes.map((v, j) =>
                            j === i
                              ? {
                                  ...v,
                                  [k]:
                                    k === "percent"
                                      ? +e.target.value
                                      : e.target.value,
                                }
                              : v,
                          ),
                        )
                      }
                    />
                  </Field>
                ))}
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Remove tax rule"
                  onClick={() =>
                    set(
                      "taxes",
                      p.taxes.filter((_, j) => j !== i),
                    )
                  }
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
            <button
              type="button"
              className="btn outline"
              onClick={() =>
                set("taxes", [
                  ...p.taxes,
                  { hsn: "", effective: indiaDay(Date.now()), percent: 0 },
                ])
              }
            >
              <Plus size={14} />
              Add tax rule
            </button>
          </>
        )}
        <Problem message={error} />
        <div className="settings-actions">
          <span>
            {demo
              ? "Sample profile · Changes reset on reload."
              : "Changes apply only to your shop."}
          </span>
          <button className="btn primary" disabled={busy}>
            {setup && tab !== "Tax settings" ? (
              <ArrowRight size={15} />
            ) : (
              <Save size={15} />
            )}{" "}
            {busy
              ? "Saving…"
              : setup && tab !== "Tax settings"
                ? "Continue"
                : setup
                  ? "Finish setup"
                  : "Save settings"}
          </button>
        </div>
      </form>
      <BackupRestoreSection />
      <AutoSmsSection />
      <DemoDataSection />
      <DangerZoneSection />
      {deviceId && (
        <p className="muted">
          Device ID <code>{deviceId}</code>{" "}
          <button
            className="btn outline"
            onClick={() =>
              navigator.clipboard
                .writeText(deviceId)
                .then(() => {
                  setDeviceIdCopied(true);
                  notify("Device ID copied.");
                })
                .catch((e) => E(err(e)))
            }
          >
            <Copy size={14} />
            {deviceIdCopied ? "Copied!" : "Copy Device ID"}
          </button>
        </p>
      )}
      <p className="muted">App version {APP_VERSION}</p>
    </>
  );
}
