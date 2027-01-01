"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Checkbox, Choice, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { Box, Pill } from "@/components/admin/ui";
import { StorageForm } from "@/components/files/StorageForm";
import { useGdriveResult } from "@/components/files/useGdriveResult";
import { fmtBytes } from "@/components/files/BackupPanels";
import { fmtDateTime } from "@/lib/format";
import { STORAGE_PRESETS } from "@/lib/files/presets";
import {
  adminBackupDownload, adminBackupNow, adminCheckBackup, adminRemoveBackupTarget, adminSaveBackupSchedule, adminSaveBackupTarget, adminSetStorageLock, adminTestBackupTarget,
  type AdminRunView, type StorageBackupView, type TargetView,
} from "@/lib/services/storage-backup-admin";

/** Super admin › Businesses › (business) › Storage & backup — docs/31 §A2, mock-up docs/mockups/super-admin-storage-backup.html. */
const KEEP = [7, 14, 30, 60, 90, 180, 365];
const MONTHLY = [0, 3, 6, 12, 24, 36];
const keepLabel = (d: number) => (d === 7 ? "1 week" : d === 14 ? "2 weeks" : d === 365 ? "1 year" : d % 30 === 0 ? `${d / 30} month${d > 30 ? "s" : ""}` : `${d} days`);
const monthlyLabel = (m: number) => (m === 0 ? "None" : m % 12 === 0 ? `${m / 12} year${m > 12 ? "s" : ""}` : `${m} months`);
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);

export function StorageBackupTab({ v, defaultLabel }: { v: StorageBackupView; defaultLabel: string }) {
  useGdriveResult();
  return (
    <div className="grid items-start gap-3.5 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-3.5">
        <FilesBox v={v} defaultLabel={defaultLabel} />
        <DestinationsBox v={v} />
      </div>
      <div className="flex min-w-0 flex-col gap-3.5">
        <ScheduleBox v={v} />
        <RunsBox v={v} />
      </div>
    </div>
  );
}

// ───────────────────────────── file storage ─────────────────────────────
function FilesBox({ v, defaultLabel }: { v: StorageBackupView; defaultLabel: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const own = v.storage.provider === "s3";
  const lock = async (locked: boolean) => {
    setBusy(true);
    const r = await adminSetStorageLock({ businessId: v.businessId, locked });
    setBusy(false);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(locked ? "The business now sees its storage read only" : "The business can change its storage again"); router.refresh();
  };
  return (
    <Box title={<>File storage {own ? <Pill tone="blue">Its own store</Pill> : <Pill tone="soft">Platform default</Pill>}{v.storage.lastError && <Pill tone="redsoft">Error</Pill>}</>} pad>
      <StorageForm mode="admin" businessId={v.businessId} view={v.storage} defaultLabel={defaultLabel} />
      <p className="mt-2 text-[12px] text-ink-soft">Product pictures, attachments, exports and statements. On a change, the files already stored are copied to the new store; the old one is read from until the copy is done.</p>
      <div className="mt-3 flex items-center gap-3 rounded-lg bg-zebra px-3 py-2">
        <Checkbox label="Managed by you" checked={v.locked} disabled={busy} onChange={(e) => lock(e.target.checked)} />
        <span className="text-[12px] text-ink-soft">The business sees its storage and backups in Settings, but can&apos;t change them (&ldquo;Managed by your provider&rdquo;).</span>
      </div>
    </Box>
  );
}

// ───────────────────────────── backup destinations ─────────────────────────────
function DestinationsBox({ v }: { v: StorageBackupView }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [edit, setEdit] = useState<{ slot: "primary" | "secondary"; t: TargetView | null } | null>(null);
  const primary = v.targets.find((t) => t.slot === "primary")!;
  const second = v.targets.find((t) => t.slot === "secondary") ?? null;
  const separate = primary.mode === "s3";
  const toFiles = async () => {
    if (!separate) return;
    if (!(await ask({ title: "Back up to the file store again?", message: "New backups go to the business's file store. Copies already in the separate store stay there and are no longer read or deleted from here.", confirmLabel: "Use the file store", danger: false }))) return;
    const r = await adminSaveBackupTarget({ businessId: v.businessId, slot: "primary", mode: "files", encrypt: primary.encrypted, passphrase: null });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast("Saved"); router.refresh();
  };
  const removeSecond = async () => {
    if (!(await ask({ title: "Stop the second copy?", message: "Backups go only to the first destination. Copies already in the second store stay there.", confirmLabel: "Stop the second copy", danger: true }))) return;
    const r = await adminRemoveBackupTarget({ businessId: v.businessId, slot: "secondary" });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast("Second copy stopped"); router.refresh();
  };
  return (
    <Box title={<>Backup destination{!second && <span className="ml-auto"><Button type="button" variant="secondary" onClick={() => setEdit({ slot: "secondary", t: null })}>+ Second copy</Button></span>}</>} pad>
      <div className="flex flex-wrap items-center gap-2 text-[13.5px]">
        <span className="w-[130px] text-ink-soft">Backups go to</span>
        <div className="grid grid-cols-2 gap-1.5">
          <Choice on={!separate} onClick={toFiles}>Same as file storage</Choice>
          <Choice on={separate} onClick={() => setEdit({ slot: "primary", t: separate ? primary : null })}>A separate store</Choice>
        </div>
      </div>
      <div className="mt-3 flex flex-col gap-2">
        <TargetCard n={1} tz={v.timeZone} t={primary} onEdit={() => setEdit({ slot: "primary", t: primary })} />
        {second && <TargetCard n={2} tz={v.timeZone} t={second} onEdit={() => setEdit({ slot: "secondary", t: second })} onRemove={removeSecond} />}
      </div>
      {v.targets.filter((t) => t.lastError).map((t) => (
        <Alert key={t.slot}>{t.slot === "secondary" ? "Second copy" : "Backup"} failed: {t.lastError}</Alert>
      ))}
      <p className="mt-2 text-[12px] text-ink-soft">An encrypted copy needs its passphrase to be opened outside this app. The server keeps it sealed, so downloads and checks from here still work.</p>
      {edit && <TargetModal gdriveReady={v.gdriveReady} businessId={v.businessId} slot={edit.slot} t={edit.t} onClose={() => setEdit(null)} />}
      {confirmDialog}
    </Box>
  );
}

function TargetCard({ n, t, tz, onEdit, onRemove }: { n: number; t: TargetView; tz: string; onEdit: () => void; onRemove?: () => void }) {
  return (
    <div className="grid grid-cols-[34px_1fr_auto] items-center gap-x-2.5 rounded-lg border border-line-soft px-3 py-2.5">
      <span className="grid h-[34px] w-[34px] place-items-center rounded-lg bg-brand-soft text-[12px] font-bold text-accent">{n}</span>
      <div className="min-w-0">
        <b className="text-[13.5px]">{t.label}</b> {t.slot === "secondary" && <Pill tone="grey">Second copy</Pill>}
        <span className="block truncate font-mono text-[12px] text-ink-soft">
          {t.mode === "gdrive" ? [t.accessKeyId, t.prefix].filter(Boolean).join(" · ") : t.mode === "s3" ? [t.endpoint, t.region, t.accessKeyId && `key ${t.accessKeyId.slice(0, 6)}…`].filter(Boolean).join(" · ") : "Wherever the business's files are (above)"}
          {t.encrypted && " · 🔒 encrypted"}
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        {t.lastError ? <Pill tone="redsoft">Failed</Pill> : t.lastOkAt ? <Pill tone="blue">Last OK {fmtDateTime(t.lastOkAt, tz)}</Pill> : null}
        <Button type="button" variant="secondary" onClick={onEdit}>Edit</Button>
        {onRemove && <Button type="button" variant="secondary" onClick={onRemove}>Remove</Button>}
      </div>
    </div>
  );
}

function TargetModal({ businessId, slot, t, gdriveReady, onClose }: { businessId: number; slot: "primary" | "secondary"; t: TargetView | null; gdriveReady: boolean; onClose: () => void }) {
  const router = useRouter();
  // Google Drive is offered for the second copy (docs/31 §A4): signed in there, not typed here
  const [drive, setDrive] = useState(t?.mode === "gdrive");
  const connected = t?.mode === "gdrive";
  const s3 = !drive && (slot === "secondary" || !t || t.mode === "s3");
  const [preset, setPreset] = useState(t?.preset ?? "r2");
  const [f, setF] = useState({ endpoint: t?.endpoint ?? "", region: t?.region ?? "", bucket: t?.bucket ?? "", prefix: t?.prefix ?? "", accessKeyId: t?.accessKeyId ?? "", secret: "", passphrase: "" });
  const [pathStyle, setPathStyle] = useState(t?.pathStyle ?? true);
  const [encrypt, setEncrypt] = useState(t?.encrypted ?? false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const pre = STORAGE_PRESETS.find((x) => x.key === preset) ?? STORAGE_PRESETS[STORAGE_PRESETS.length - 1]!;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((v) => ({ ...v, [k]: e.target.value }));
  const pick = (k: string) => { setPreset(k); const x = STORAGE_PRESETS.find((y) => y.key === k); if (x) { setPathStyle(x.pathStyle); if (!f.region) setF((v) => ({ ...v, region: x.region })); } };
  const body = () => ({ businessId, slot, mode: drive ? "gdrive" as const : s3 ? "s3" as const : "files" as const, preset, ...f, secret: f.secret || null, passphrase: f.passphrase || null, pathStyle, encrypt });
  const run = async (what: "save" | "test") => {
    setBusy(what); setErrors({});
    const r = await (what === "save" ? adminSaveBackupTarget(body()) : adminTestBackupTarget(body()));
    setBusy(null);
    if (!r.ok) { setErrors((r.error.fieldErrors ?? {}) as Record<string, string[]>); toast(r.error.message, "error"); return; }
    if (what === "test") { toast(drive ? "Google Drive works: a test file was saved and deleted" : "The store works: a test file was saved, read back and deleted"); return; }
    const made = (r.data as { passphrase: string | null }).passphrase;
    router.refresh();
    if (made) { setShown(made); return; }
    toast("Saved"); onClose();
  };
  if (shown) {
    return (
      <Modal title="Write down the passphrase" onClose={onClose}>
        <div className="flex flex-col gap-3">
          <p className="text-[13.5px]">Backups to this destination are now encrypted with:</p>
          <p className="select-all rounded-lg bg-zebra px-3 py-2.5 text-center font-mono text-[16px] font-semibold tracking-wide">{shown}</p>
          <p className="text-[12.5px] text-ink-soft">It is shown only now. Keep it somewhere safe: anyone opening a copy outside this app (for example after downloading it straight from the store) needs it.</p>
          <div className="flex justify-end"><Button type="button" onClick={onClose}>I have written it down</Button></div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title={slot === "secondary" ? "Second copy of backups" : "Backup destination"} onClose={onClose} width="w-[660px]">
      <form onSubmit={(e) => { e.preventDefault(); void run("save"); }} className="flex flex-col gap-3" data-hotkey-form>
        {(s3 || drive) && (
          <div className="flex flex-wrap gap-1.5">
            {STORAGE_PRESETS.map((x) => <Choice key={x.key} on={!drive && preset === x.key} onClick={() => { setDrive(false); pick(x.key); }}>{x.label}</Choice>)}
            {slot === "secondary" && <Choice on={drive} onClick={() => setDrive(true)}>Google Drive</Choice>}
          </div>
        )}
        {drive && (
          <div className="flex flex-col gap-2 rounded-lg bg-brand-soft px-3 py-2.5 text-[13px]">
            {connected
              ? <p>Signed in as <b>{t!.accessKeyId}</b>. Copies go to the folder <b>{t!.prefix}</b>.</p>
              : <p>Sign in with the Google account that should keep the copies. Quikpair sees only the files it puts there. Encryption can be switched on afterwards.</p>}
            {gdriveReady
              ? <a href={`/api/backups/google/start?business=${businessId}`} className="inline-flex h-[38px] w-fit items-center rounded-lg bg-brand px-3.5 text-[14px] font-semibold text-white">{connected ? "Sign in again" : "Sign in with Google"}</a>
              : <p className="text-stop">Fill in the website&apos;s Google client first: <a className="font-medium underline" href="/admin/google-drive">Super admin › Google Drive backups</a>.</p>}
          </div>
        )}
        {s3 && <>
          <p className="rounded-lg bg-brand-soft px-3 py-2 text-[12.5px] text-accent-2">{pre.hint}</p>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="sm:col-span-2"><Field label="Address (endpoint)" error={errors.endpoint} required><Input value={f.endpoint} onChange={set("endpoint")} placeholder={pre.endpoint} spellCheck={false} autoComplete="off" className="font-mono" /></Field></div>
            <Field label="Region" error={errors.region}><Input value={f.region} onChange={set("region")} placeholder={pre.region} spellCheck={false} autoComplete="off" className="font-mono" /></Field>
            <Field label="Bucket" error={errors.bucket} required><Input value={f.bucket} onChange={set("bucket")} spellCheck={false} autoComplete="off" className="font-mono" /></Field>
            <Field label="Folder in the bucket" error={errors.prefix} hint="Blank = quikpair-backups"><Input value={f.prefix} onChange={set("prefix")} placeholder="quikpair-backups" spellCheck={false} autoComplete="off" className="font-mono" /></Field>
            <Field label="Access key ID" error={errors.accessKeyId} required><Input value={f.accessKeyId} onChange={set("accessKeyId")} spellCheck={false} autoComplete="off" className="font-mono" /></Field>
            <div className="sm:col-span-2"><Field label="Secret access key" error={errors.secret} required={!t?.secretSaved} hint={t?.secretSaved ? "Saved — leave blank to keep it" : "Kept sealed, never shown again"}>
              <Input type="password" value={f.secret} onChange={set("secret")} placeholder={t?.secretSaved ? "•••••••••••• — type to replace" : ""} autoComplete="new-password" className="font-mono" /></Field></div>
            <Checkbox label="Path-style addresses (endpoint/bucket/file)" checked={pathStyle} onChange={(e) => setPathStyle(e.target.checked)} />
          </div>
        </>}
        {(!drive || connected) && <div className="rounded-lg border border-line-soft px-3 py-2">
          <Checkbox label="Encrypt backups with a passphrase" checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} />
          <p className="-mt-1 text-[12px] text-ink-soft">AES-256 on the file before it leaves the server. Without the passphrase a copy can&apos;t be opened, even by the store&apos;s owner.</p>
          {encrypt && (
            <div className="mt-2">
              <Field label="Passphrase" error={errors.passphrase} hint={t?.encrypted ? "Saved — leave blank to keep it" : "Leave blank and one is made for you (shown once)"}>
                <Input type="password" value={f.passphrase} onChange={set("passphrase")} autoComplete="new-password" placeholder={t?.encrypted ? "•••••••••••• — type to replace" : "at least 12 characters"} />
              </Field>
            </div>
          )}
          {encrypt && t?.encrypted && f.passphrase && <p className="mt-1 text-[12px] text-ink-soft">Copies made before keep the passphrase they were made with: the server can no longer open them once it is replaced.</p>}
        </div>}
        {!drive && <p className="text-[12px] text-ink-soft">Save first saves a small test file in the folder, reads it back and deletes it.</p>}
        <div className="flex justify-end gap-2 border-t border-line-soft pt-3">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          {(s3 || connected && drive) && <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => run("test")}>{busy === "test" ? "Testing…" : "Test"}</Button>}
          {(!drive || connected) && <Button type="submit" disabled={busy !== null}>{busy === "save" ? "Testing and saving…" : "Save"}</Button>}
        </div>
      </form>
    </Modal>
  );
}

// ───────────────────────────── schedule ─────────────────────────────
function ScheduleBox({ v }: { v: StorageBackupView }) {
  const router = useRouter();
  const p = v.policy;
  const [enabled, setEnabled] = useState(p.enabled || !p.platformEnabled);
  const [runAt, setRunAt] = useState(p.ownRunAt ?? "");
  const [keepDays, setKeepDays] = useState(p.ownKeepDays === null ? "" : String(p.ownKeepDays));
  const [keepMonthly, setKeepMonthly] = useState(p.ownKeepMonthly === null ? "" : String(p.ownKeepMonthly));
  const [busy, setBusy] = useState<string | null>(null);
  const save = async () => {
    setBusy("save");
    const r = await adminSaveBackupSchedule({ businessId: v.businessId, enabled, runAt: runAt || null, keepDays: keepDays ? Number(keepDays) : null, keepMonthly: keepMonthly === "" ? null : Number(keepMonthly) });
    setBusy(null);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast("Saved"); router.refresh();
  };
  const now = async () => {
    setBusy("now");
    const r = await adminBackupNow({ businessId: v.businessId });
    setBusy(null);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast("Backup started — it shows below within about 5 minutes");
  };
  const check = async () => {
    setBusy("check");
    const r = await adminCheckBackup({ businessId: v.businessId });
    setBusy(null);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast("Checking the latest backup — the result shows here within a few minutes");
  };
  const row = "flex flex-wrap items-center gap-2.5 text-[13.5px]";
  const lbl = "w-[150px] text-ink-soft";
  return (
    <Box title={<>Schedule<span className="ml-auto"><Button type="button" onClick={now} disabled={busy !== null}>{busy === "now" ? "Starting…" : "Back up now"}</Button></span></>} pad>
      {!p.platformEnabled && <Alert tone="info">Daily backups are switched off for every business (Super admin › Storage).</Alert>}
      <div className="flex flex-col gap-2">
        <div className={row}><span className={lbl}>Daily backup</span><Checkbox label={enabled ? "On" : "Off"} checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /></div>
        <div className={row}><span className={lbl}>Time</span>
          <Select value={runAt} onChange={(e) => setRunAt(e.target.value)} className="w-[150px]"><option value="">Default ({p.defaultRunAt})</option>{TIMES.map((x) => <option key={x} value={x}>{x}</option>)}</Select>
          <span className="text-[12px] text-ink-soft">{v.timeZone} (the business&apos;s time)</span></div>
        <div className={row}><span className={lbl}>Keep daily copies</span>
          <Select value={keepDays} onChange={(e) => setKeepDays(e.target.value)} className="w-[150px]"><option value="">Default ({keepLabel(p.defaultKeepDays)})</option>{KEEP.map((d) => <option key={d} value={d}>{keepLabel(d)}</option>)}</Select></div>
        <div className={row}><span className={lbl}>Keep monthly copies</span>
          <Select value={keepMonthly} onChange={(e) => setKeepMonthly(e.target.value)} className="w-[150px]"><option value="">Default ({monthlyLabel(p.defaultKeepMonthly)})</option>{MONTHLY.map((m) => <option key={m} value={m}>{monthlyLabel(m)}</option>)}</Select>
          <span className="text-[12px] text-ink-soft">the first copy of each month</span></div>
        <div className={row}><span className={lbl}>Last check</span>
          <span className="min-w-0 flex-1">{v.lastCheck ? <>{v.lastCheck.ok ? <b className="text-accent">✓</b> : <b className="text-stop">✕</b>} {fmtDateTime(v.lastCheck.at, v.timeZone)} · {v.lastCheck.note}</> : <span className="text-ink-soft">Never checked</span>}</span>
          <Button type="button" variant="secondary" onClick={check} disabled={busy !== null}>{busy === "check" ? "Starting…" : "Check latest backup"}</Button></div>
      </div>
      <p className="mt-2 text-[12px] text-ink-soft">A check fetches the copy from its store, opens it, reads every table and compares the rows with what it held when it was made. The live data isn&apos;t touched.</p>
      <div className="mt-2.5"><Button type="button" onClick={save} disabled={busy !== null}>{busy === "save" ? "Saving…" : "Save"}</Button></div>
    </Box>
  );
}

// ───────────────────────────── runs ─────────────────────────────
function RunsBox({ v }: { v: StorageBackupView }) {
  const [only, setOnly] = useState<"all" | "failed">("all");
  const [busy, setBusy] = useState<number | null>(null);
  const runs = v.runs.filter((r) => only === "all" || r.status === "failed");
  const failed = v.runs.filter((r) => r.status === "failed").length;
  const kept = v.runs.filter((r) => r.status === "ok").length;
  const hasSecond = v.targets.some((t) => t.slot === "secondary") || v.runs.some((r) => r.target === "secondary");
  const download = async (r: AdminRunView) => {
    setBusy(r.id);
    const res = await adminBackupDownload({ runId: r.id });
    setBusy(null);
    if (!res.ok) { toast(res.error.message, "error"); return; }
    window.location.href = res.data.url;
  };
  const check = async (r: AdminRunView) => {
    setBusy(r.id);
    const res = await adminCheckBackup({ businessId: v.businessId, runId: r.id });
    setBusy(null);
    if (!res.ok) { toast(res.error.message, "error"); return; }
    toast("Checking — the result shows on the row within a few minutes");
  };
  return (
    <Box title={<>Backups <Pill tone="grey">{kept} kept</Pill><span className="ml-auto flex gap-1">
      <Choice on={only === "all"} onClick={() => setOnly("all")}>All</Choice>
      <Choice on={only === "failed"} onClick={() => setOnly("failed")}>Failed {failed}</Choice>
    </span></>}>
      <div className="overflow-x-auto">
        <table className="dt">
          <thead><tr><th>When</th>{hasSecond && <th>Where</th>}<th className="num">Size</th><th>Status</th><th /></tr></thead>
          <tbody>
            {runs.length === 0 && <tr><td colSpan={5} className="text-ink-soft">{only === "failed" ? "No failed backups." : "No backups yet."}</td></tr>}
            {runs.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap">{fmtDateTime(r.at, v.timeZone)}{(r.manual || r.monthly) && <span className="block text-[12px] text-ink-soft">{[r.manual && "by hand", r.monthly && "monthly copy"].filter(Boolean).join(" · ")}</span>}</td>
                {hasSecond && <td>{r.target === "secondary" ? "2 · second copy" : "1"}</td>}
                <td className="num">{fmtBytes(r.bytes)}</td>
                <td>
                  {r.status === "ok" ? <Pill tone="blue">OK</Pill> : r.status === "failed" ? <Pill tone="redsoft">Failed</Pill> : <Pill tone="soft">{r.status === "running" ? "Running" : r.status}</Pill>}
                  {r.encrypted && <span title="Encrypted"> 🔒</span>}
                  {r.checkedAt && <span className={`ml-1 text-[12px] ${r.checkOk ? "text-accent" : "text-stop"}`} title={r.checkNote ?? ""}>{r.checkOk ? "✓ checked" : "✕ check failed"}</span>}
                  {r.error && <span className="block max-w-[260px] truncate text-[12px] text-stop" title={r.error}>{r.error}</span>}
                  {r.elsewhere && <span className="block text-[12px] text-ink-soft">in the store before</span>}
                </td>
                <td className="whitespace-nowrap text-right text-[13px]">
                  {r.status === "ok" && !r.elsewhere && <>
                    <button type="button" className="font-medium text-accent hover:underline" disabled={busy !== null} onClick={() => check(r)}>Check</button>
                    <button type="button" className="ml-3 font-medium text-accent hover:underline" disabled={busy !== null} onClick={() => download(r)}>{busy === r.id ? "…" : "Download"}</button>
                  </>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Box>
  );
}
