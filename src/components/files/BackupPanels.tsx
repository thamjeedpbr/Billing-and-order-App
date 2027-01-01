"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { fmtBytes } from "@/lib/format-bytes";
import { Alert, Badge, Button, Checkbox, Field, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useTimeZone } from "@/components/phone/CountryContext";
import { useConfirm } from "@/components/ui/useConfirm";
import { useGdriveResult } from "./useGdriveResult";
import { fmtDateTime } from "@/lib/format";
import { backupDownload, backupNow, disconnectDrive, saveBusinessBackup, savePlatformBackup, type BackupRunView } from "@/lib/services/backup-admin";

/** docs/12 §6c — the daily-backup settings (Super admin) and a business's backups (Settings › Backups). */
// a server page can't call a function from this "use client" file: it imports fmtBytes from lib/format-bytes
export { fmtBytes };
const KEEP = [7, 14, 30, 60, 90, 180, 365];
const keepLabel = (d: number) => (d === 7 ? "1 week" : d === 14 ? "2 weeks" : d === 365 ? "1 year" : d % 30 === 0 ? `${d / 30} month${d > 30 ? "s" : ""}` : `${d} days`);

type Policy = { enabled: boolean; keepDays: number; ownKeepDays: number | null; defaultKeepDays: number; runAt: string; defaultRunAt: string; keepMonthly: number; defaultKeepMonthly: number };
const MONTHLY = [0, 3, 6, 12, 24, 36];
const monthlyLabel = (m: number) => (m === 0 ? "None" : m % 12 === 0 ? `${m / 12} year${m > 12 ? "s" : ""}` : `${m} months`);
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);

export function PlatformBackupForm({ policy, summary }: { policy: Policy; summary: { ok: number; failed: number; bytes: number; failures: Array<{ id: number; name: string; error: string | null; at: Date | string }>; stored: { n: number; bytes: number } } }) {
  const router = useRouter();
  const tz = useTimeZone();
  const [enabled, setEnabled] = useState(policy.enabled);
  const [keepDays, setKeep] = useState(policy.defaultKeepDays);
  const [runAt, setRunAt] = useState(policy.defaultRunAt);
  const [keepMonthly, setKeepMonthly] = useState(policy.defaultKeepMonthly);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const r = await savePlatformBackup({ enabled, keepDays, runAt, keepMonthly });
    setBusy(false);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast("Saved"); router.refresh();
  };
  return (
    <div className="flex flex-col gap-2.5">
      <p className="-mt-1 text-[12.5px] text-ink-soft">Every day, at each business&apos;s own time, its data is saved as a restorable file in its store — its own store when it has one, or the backup destination set on the business (Storage &amp; backup tab). Copies older than the keep time are deleted; the newest good copy always stays.</p>
      <Checkbox label="Back up every business every day" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
      <Field label="Time of day (default)" hint="In each business's own time zone; a business can have its own">
        <Select value={runAt} onChange={(e) => setRunAt(e.target.value)}>{TIMES.map((x) => <option key={x} value={x}>{x}</option>)}</Select>
      </Field>
      <Field label="Keep copies for (default)" hint="A business can choose its own in Settings › Backups">
        <Select value={keepDays} onChange={(e) => setKeep(Number(e.target.value))}>{KEEP.map((d) => <option key={d} value={d}>{keepLabel(d)}</option>)}</Select>
      </Field>
      <Field label="Keep monthly copies (default)" hint="The first copy of each month, kept past the daily keep time">
        <Select value={keepMonthly} onChange={(e) => setKeepMonthly(Number(e.target.value))}>{MONTHLY.map((m) => <option key={m} value={m}>{monthlyLabel(m)}</option>)}</Select>
      </Field>
      <div><Button type="button" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save"}</Button></div>
      <div className="mt-1 border-t border-line pt-2 text-[12.5px]">
        <div>Last 24 hours: <b>{summary.ok}</b> backed up ({fmtBytes(summary.bytes)}){summary.failed ? <>, <b className="text-stop">{summary.failed} failed</b></> : null}. Kept now: {summary.stored.n} copies, {fmtBytes(summary.stored.bytes)}.</div>
        {summary.failures.length > 0 && (
          <ul className="mt-1.5 flex flex-col gap-1">
            {summary.failures.map((f, i) => <li key={i}><a className="font-medium text-accent" href={`/admin/businesses/${f.id}`}>{f.name}</a> <span className="text-ink-soft">{fmtDateTime(f.at, tz)} — {f.error}</span></li>)}
          </ul>
        )}
      </div>
    </div>
  );
}

type DriveView = { account: string | null; folder: string | null; lastOkAt: string | null; lastError: string | null };

/** The company's own Google Drive as a second copy (docs/31 §A4). */
function DriveBox({ drive, locked }: { drive: DriveView; locked: boolean }) {
  const router = useRouter();
  const tz = useTimeZone();
  const { ask, confirmDialog } = useConfirm();
  useGdriveResult();
  const disconnect = async () => {
    if (!(await ask({ title: "Stop copying to Google Drive?", message: "New backups no longer go there. Copies already in your Drive stay. To remove Quikpair's access too, use your Google account's permissions page.", confirmLabel: "Disconnect", danger: true }))) return;
    const r = await disconnectDrive({});
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast("Google Drive disconnected"); router.refresh();
  };
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2.5 text-[13px]">
      <div className="min-w-0 flex-1">
        <b>Google Drive</b>
        {drive.account
          ? <span className="block text-ink-soft">A copy of every backup goes to {drive.account}, folder {drive.folder}.{drive.lastOkAt && ` Last copy ${fmtDateTime(drive.lastOkAt, tz)}.`}</span>
          : <span className="block text-ink-soft">Keep a second copy of every backup in your own Google Drive. Quikpair sees only the files it puts there.</span>}
        {drive.lastError && <span className="block text-stop">{drive.lastError}</span>}
      </div>
      {!locked && drive.account && <Button type="button" variant="ghost" onClick={disconnect}>Disconnect</Button>}
      {!locked && <Button type="button" variant="secondary" onClick={() => window.location.assign("/api/backups/google/start")}>{drive.account ? "Sign in again" : "Connect Google Drive"}</Button>}
      {confirmDialog}
    </div>
  );
}

const STATUS: Record<string, { label: string; tone: "green" | "red" | "amber" }> = { ok: { label: "Saved", tone: "green" }, failed: { label: "Failed", tone: "red" }, running: { label: "Running", tone: "amber" } };

export function BusinessBackups({ policy, store, runs, locked = false, destinations = [], drive = null }: { policy: Policy; store: "own" | "platform" | "built-in"; runs: BackupRunView[]; locked?: boolean; destinations?: Array<{ slot: string; label: string; encrypted: boolean }>; drive?: DriveView | null }) {
  const router = useRouter();
  const tz = useTimeZone();
  const [keep, setKeep] = useState<string>(policy.ownKeepDays === null ? "" : String(policy.ownKeepDays));
  const [busy, setBusy] = useState<string | null>(null);
  const save = async () => {
    setBusy("save");
    const r = await saveBusinessBackup({ keepDays: keep ? Number(keep) : null });
    setBusy(null);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast("Saved"); router.refresh();
  };
  const now = async () => {
    setBusy("now");
    const r = await backupNow({});
    setBusy(null);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast("Backup started — it shows here within about 5 minutes"); router.refresh();
  };
  const download = async (id: number) => {
    setBusy(`d${id}`);
    const r = await backupDownload({ id });
    setBusy(null);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    window.location.assign(r.data.url);
  };
  return (
    <div className="flex flex-col gap-3">
      {!policy.enabled && <Alert tone="info">Nightly backups are switched off for now. You can still make one with Back up now.</Alert>}
      <p className="text-[12.5px] text-ink-soft">
        Every day at {policy.runAt} a copy of all this business&apos;s data is saved{" "}
        {destinations.some((d) => d.label !== "The business's file store")
          ? <b>{destinations.map((d) => d.label === "The business's file store" ? "your file store" : d.label).join(" and ")}</b>
          : store === "own" ? <b>in your own store</b> : "in Quikpair's storage"}
        {destinations.some((d) => d.encrypted) && ", encrypted"}. It can be restored with the desktop app (Restore) or by Quikpair support.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        {locked
          ? <p className="text-[13px]">Kept {keepLabel(policy.keepDays)}{policy.keepMonthly ? `, plus one copy a month for ${monthlyLabel(policy.keepMonthly).toLowerCase()}` : ""} · <span className="text-ink-soft">managed by your provider</span></p>
          : <>
            <Field label="Keep copies for">
              <Select value={keep} onChange={(e) => setKeep(e.target.value)}>
                <option value="">Default ({keepLabel(policy.defaultKeepDays)})</option>
                {KEEP.map((d) => <option key={d} value={d}>{keepLabel(d)}</option>)}
              </Select>
            </Field>
            <Button type="button" onClick={save} disabled={busy !== null}>{busy === "save" ? "Saving…" : "Save"}</Button>
          </>}
        <Button type="button" variant="secondary" className="ml-auto" onClick={now} disabled={busy !== null}>{busy === "now" ? "Starting…" : "Back up now"}</Button>
      </div>
      {drive && <DriveBox drive={drive} locked={locked} />}
      <p className="text-[12px] text-ink-soft">Older copies are deleted each day. The newest good copy is always kept.</p>
      <div className="overflow-x-auto">
        <table className="w-full text-[12.5px]">
          <thead><tr className="text-left text-ink-soft"><th className="py-1.5 pr-3 font-medium">When</th><th className="pr-3 font-medium">Status</th><th className="pr-3 text-right font-medium">Size</th><th /></tr></thead>
          <tbody>
            {runs.length === 0 && <tr><td colSpan={4} className="py-3 text-ink-soft">No backups yet. The first one is made tonight, or use Back up now.</td></tr>}
            {runs.filter((r) => r.target !== "secondary").map((r) => {
              const st = STATUS[r.status] ?? { label: r.status, tone: "amber" as const };
              return (
                <tr key={r.id} className="border-t border-line">
                  <td className="py-1.5 pr-3">{fmtDateTime(r.at, tz)}{r.manual && <span className="ml-1.5 text-ink-soft">(by hand)</span>}</td>
                  <td className="pr-3"><Badge tone={st.tone}>{st.label}</Badge>{r.error && <span className="ml-2 text-stop">{r.error}</span>}</td>
                  <td className="pr-3 text-right tabular-nums">{fmtBytes(r.bytes)}</td>
                  <td className="text-right">{r.status === "ok" && <button type="button" className="font-medium text-accent" disabled={busy !== null} onClick={() => download(r.id)}>{busy === `d${r.id}` ? "…" : "Download"}</button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
