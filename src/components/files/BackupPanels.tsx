"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Badge, Button, Checkbox, Field, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fmtDateTime } from "@/lib/format";
import { backupDownload, backupNow, saveBusinessBackup, savePlatformBackup, type BackupRunView } from "@/lib/services/backup-admin";

/** docs/12 §6c — the daily-backup settings (Super admin) and a business's backups (Settings › Backups). */
const KEEP = [7, 14, 30, 60, 90, 180, 365];
const keepLabel = (d: number) => (d === 7 ? "1 week" : d === 14 ? "2 weeks" : d === 365 ? "1 year" : d % 30 === 0 ? `${d / 30} month${d > 30 ? "s" : ""}` : `${d} days`);
export const fmtBytes = (n: number | null) => n === null ? "—" : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`;

type Policy = { enabled: boolean; keepDays: number; ownKeepDays: number | null; defaultKeepDays: number };

export function PlatformBackupForm({ policy, summary }: { policy: Policy; summary: { ok: number; failed: number; bytes: number; failures: Array<{ id: number; name: string; error: string | null; at: Date | string }>; stored: { n: number; bytes: number } } }) {
  const router = useRouter();
  const tz = useTimeZone();
  const [enabled, setEnabled] = useState(policy.enabled);
  const [keepDays, setKeep] = useState(policy.defaultKeepDays);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const r = await savePlatformBackup({ enabled, keepDays });
    setBusy(false);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast("Saved"); router.refresh();
  };
  return (
    <div className="flex flex-col gap-2.5">
      <p className="-mt-1 text-[12.5px] text-ink-soft">Every night at 02:00 (India time) each business's data is saved as a restorable file in its store — its own store when it has one. Copies older than the keep time are deleted; the newest good copy always stays.</p>
      <Checkbox label="Back up every business every night" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
      <Field label="Keep copies for (default)" hint="A business can choose its own in Settings › Backups">
        <Select value={keepDays} onChange={(e) => setKeep(Number(e.target.value))}>{KEEP.map((d) => <option key={d} value={d}>{keepLabel(d)}</option>)}</Select>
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

const STATUS: Record<string, { label: string; tone: "green" | "red" | "amber" }> = { ok: { label: "Saved", tone: "green" }, failed: { label: "Failed", tone: "red" }, running: { label: "Running", tone: "amber" } };

export function BusinessBackups({ policy, store, runs }: { policy: Policy; store: "own" | "platform" | "built-in"; runs: BackupRunView[] }) {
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
    window.location.href = r.data.url;
  };
  return (
    <div className="flex flex-col gap-3">
      {!policy.enabled && <Alert tone="info">Nightly backups are switched off for now. You can still make one with Back up now.</Alert>}
      <p className="text-[12.5px] text-ink-soft">
        Every night at 02:00 a copy of all this business&apos;s data is saved {store === "own" ? <b>in your own store</b> : "in Quikpair's storage"} (Settings › Storage). It can be restored with the desktop app (Restore) or by Quikpair support.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Keep copies for">
          <Select value={keep} onChange={(e) => setKeep(e.target.value)}>
            <option value="">Default ({keepLabel(policy.defaultKeepDays)})</option>
            {KEEP.map((d) => <option key={d} value={d}>{keepLabel(d)}</option>)}
          </Select>
        </Field>
        <Button type="button" onClick={save} disabled={busy !== null}>{busy === "save" ? "Saving…" : "Save"}</Button>
        <Button type="button" variant="secondary" className="ml-auto" onClick={now} disabled={busy !== null}>{busy === "now" ? "Starting…" : "Back up now"}</Button>
      </div>
      <p className="text-[12px] text-ink-soft">Older copies are deleted each night. The newest good copy is always kept.</p>
      <div className="overflow-x-auto">
        <table className="w-full text-[12.5px]">
          <thead><tr className="text-left text-ink-soft"><th className="py-1.5 pr-3 font-medium">When</th><th className="pr-3 font-medium">Status</th><th className="pr-3 text-right font-medium">Size</th><th /></tr></thead>
          <tbody>
            {runs.length === 0 && <tr><td colSpan={4} className="py-3 text-ink-soft">No backups yet. The first one is made tonight, or use Back up now.</td></tr>}
            {runs.map((r) => {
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
