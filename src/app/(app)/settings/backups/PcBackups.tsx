"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Checkbox, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useTimeZone } from "@/components/phone/CountryContext";
import { desktop } from "@/lib/desktop";
import { fmtBytes } from "@/lib/format-bytes";
import { fmtDateTime } from "@/lib/format";
import { STORAGE_PRESETS } from "@/lib/files/presets";
import { KEEP_DAYS_CHOICES, KEEP_MONTHLY_CHOICES } from "@/lib/desktop/pc-backup-rules";
import type { CopyView, FileView, GdriveSignIn, PlaceKind, PlaceView } from "@/lib/services/pc-backup";
import {
  cancelPcGdrive, fetchPcBackupCopy, pcGdriveState, removePcBackupPlace, retryPcBackup, savePcBackupPlace, savePcBackupTimes, setPcBackupPassphrase, startPcGdrive, testPcBackupPlace,
} from "./pc-actions";

/** Settings › Backups on a shop PC (docs/38, mock-up docs/mockups/desktop-backup.html). */
export type PcBackupView = {
  timeZone: string; runAt: string | null; runAt2: string | null; onQuit: boolean; locked: boolean; passphraseSetAt: Date | null;
  next: Date | null; lastAt: Date | null; offPcAt: Date | null; places: PlaceView[]; files: FileView[];
  /** the server's time of reading (render stays pure) */
  at: number;
  /** this build can sign in to Google Drive (docs/38 §5c) */
  gdrive: boolean;
};

const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);
const keepLabel = (d: number) => (d === 7 ? "1 week" : d === 14 ? "2 weeks" : d === 365 ? "1 year" : d % 30 === 0 ? `${d / 30} month${d > 30 ? "s" : ""}` : `${d} days`);
const monthlyLabel = (m: number) => (m === 0 ? "None" : m % 12 === 0 ? `${m / 12} year${m > 12 ? "s" : ""}` : `${m} months`);
const KIND_LABEL: Record<string, string> = { daily: "Every day", manual: "By hand", quit: "On closing", restore: "Before a restore" };
const ICON: Record<PlaceKind, string> = { gdrive: "△", supabase: "⚡", s3: "☁", folder: "📁" };
const space = (d: { used: number | null; limit: number | null }) => (d.used == null ? "" : d.limit ? `${fmtBytes(d.used)} of ${fmtBytes(d.limit)} used` : `${fmtBytes(d.used)} used`);
const signInAgain = (p: PlaceView) => p.kind === "gdrive" && p.state === "failed" && /sign in/i.test(p.lastError ?? "");

/** The desktop shell's backup bridge, asked when used (older apps lack it). */
const bridgeOf = () => desktop()?.backup;
const OLD_APP = "Update the desktop app to do this from here (or use the app menu: This PC)";

export function PcBackups({ view, canEdit }: { view: PcBackupView; canEdit: boolean }) {
  const router = useRouter();
  const tz = useTimeZone();
  const [dir, setDir] = useState<string | null>(null); // this PC's backup folder (from the shell; null in an older app)
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ slot: number; place: PlaceView | null } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [shown, setShown] = useState<string | null>(null); // a passphrase made just now, shown once
  useEffect(() => { void bridgeOf()?.folder("get").then(setDir); }, []);

  const at = (d: Date | null) => (d ? fmtDateTime(d, tz) : "—");
  const backUpNow = async () => {
    const bridge = bridgeOf();
    if (!bridge) { toast(OLD_APP, "error"); return; }
    setBusy("now");
    const r = await bridge.now();
    setBusy(null);
    if (!r.ok) { toast(r.error ?? "Backup failed", "error"); return; }
    toast(view.places.length ? "Backed up — copies are going to your places" : "Backed up on this PC");
    setTimeout(() => router.refresh(), 1500);
  };
  const retry = async (v: { copyId?: number; placeId?: number }) => {
    setBusy(`r${v.copyId ?? v.placeId}`);
    const r = await retryPcBackup(v);
    setBusy(null);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(r.data.ok ? "Copied" : r.data.waiting ? "Still no connection — it keeps trying" : r.data.failed ? "It failed again — see the reason" : "Nothing waiting");
    router.refresh();
  };
  const remove = async (slot: number) => {
    const google = view.places.some((p) => p.slot === slot && p.kind === "gdrive");
    if (!confirm("Remove this place? Copies already there stay where they are." + (google ? " If another PC copies to the same Google account, it may have to sign in to Google Drive again." : ""))) return;
    const r = await removePcBackupPlace({ slot });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    router.refresh();
  };

  const waiting = view.places.filter((p) => p.state === "waiting");
  const failed = view.places.filter((p) => p.state === "failed");
  const offPcOld = view.places.length > 0 && (!view.offPcAt || view.at - new Date(view.offPcAt).getTime() > 48 * 3_600_000);
  const bad = offPcOld || failed.length > 0 || (!!view.lastAt && view.at - new Date(view.lastAt).getTime() > 48 * 3_600_000);
  const freeSlot = [1, 2].find((n) => !view.places.some((p) => p.slot === n));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" onClick={() => setRestoring(true)}>Restore…</Button>
        <Button type="button" disabled={busy === "now"} onClick={() => void backUpNow()}>{busy === "now" ? "Backing up…" : "Back up now"}</Button>
      </div>

      <div className={`flex flex-wrap items-center gap-3 rounded-lg border border-line border-l-[5px] bg-white px-4 py-3 ${bad ? "border-l-stop" : "border-l-accent"}`}>
        <div className="min-w-0 flex-1">
          <div className="text-[16px] font-semibold">
            {view.lastAt ? <>Backed up {at(view.lastAt)}</> : "No backup yet"}
            {view.places.length > 0 && (view.offPcAt ? <> · copied off this PC {at(view.offPcAt)}</> : <> · not copied off this PC yet</>)}
          </div>
          <div className="text-[13px] text-ink-soft">
            {!view.places.length ? "Only on this PC. Add a place below so a copy is kept somewhere else too — a broken or stolen PC takes its backups with it."
              : failed.length ? `${failed.map((p) => p.label).join(", ")}: ${failed[0]!.lastError ?? "failed"}`
              : waiting.length ? `${waiting.map((p) => p.label).join(", ")} waiting for internet — it goes up by itself.`
              : "Every place has the latest copy."}
            {view.next && <> Next backup {at(view.next)}.</>}
          </div>
        </div>
        {view.places.length > 0 && <Badge tone={failed.length || offPcOld ? "red" : waiting.length ? "amber" : "green"}>{failed.length ? "A place failed" : offPcOld ? "Not copied in 2 days" : waiting.length ? "Waiting for internet" : "Safe off this PC"}</Badge>}
      </div>

      <div className="grid items-start gap-3 lg:grid-cols-[1fr_300px]">
        <div className="flex min-w-0 flex-col gap-3">
          <Card className="flex flex-col">
            <div className="mb-1 flex items-center justify-between gap-2">
              <div><h2 className="font-bold">Where copies go</h2><p className="text-[12.5px] text-ink-soft">This PC keeps the newest 14. Add up to two places off this PC.</p></div>
              {canEdit && freeSlot && <Button type="button" variant="secondary" onClick={() => setEditing({ slot: freeSlot, place: null })}>+ Add a place</Button>}
            </div>
            <PlaceRow icon="🖥" title="This PC" detail={dir ?? "The app's backups folder"} sub="Keeps the newest 14"
              right={<><Badge tone="blue">{view.lastAt ? at(view.lastAt) : "None yet"}</Badge>
                {dir && <span className="mt-1 block text-[12px]"><button type="button" className="text-accent" onClick={() => void bridgeOf()?.folder("open")}>Open</button>{canEdit && <> · <button type="button" className="text-accent" onClick={() => void bridgeOf()?.folder("change").then(setDir)}>Change folder</button></>}</span>}</>} />
            {view.places.map((p) => (
              <PlaceRow key={p.id} icon={ICON[p.kind]} title={<>{p.label}{p.slot === 2 && <span className="ml-1.5"><Badge>second copy</Badge></span>}</>} detail={p.detail}
                sub={`Keep ${keepLabel(p.keepDays)}${p.keepMonthly ? ` + ${monthlyLabel(p.keepMonthly)} monthly` : ""}${view.locked ? " · 🔒 locked" : ""}${p.drive && space(p.drive) ? ` · Drive ${space(p.drive)}` : ""}`}
                right={<>
                  {p.state === "failed" ? <Badge tone="red">Failed</Badge> : p.state === "waiting" ? <Badge tone="amber">Waiting for internet</Badge> : p.lastOkAt ? <Badge tone="green">Copied {at(p.lastOkAt)}</Badge> : <Badge>Nothing yet</Badge>}
                  <span className="mt-1 block text-[12px] text-ink-soft">
                    {p.pending > 0 && p.nextTryAt && <>next try {fmtDateTime(p.nextTryAt, tz)} · </>}
                    {p.pending > 0 && <><button type="button" className="text-accent" disabled={busy === `r${p.id}`} onClick={() => void retry({ placeId: p.id })}>Try now</button>{canEdit && " · "}</>}
                    {canEdit && <><button type="button" className="text-accent" onClick={() => setEditing({ slot: p.slot, place: p })}>Edit</button> · <button type="button" className="text-stop" onClick={() => void remove(p.slot)}>Remove</button></>}
                  </span>
                  {p.state === "failed" && p.lastError && <span className="mt-1 block max-w-[260px] text-[12px] text-stop">{p.lastError}</span>}
                  {canEdit && signInAgain(p) && <span className="mt-1 block"><Button type="button" variant="secondary" onClick={() => setEditing({ slot: p.slot, place: p })}>Sign in again</Button></span>}
                </>} />
            ))}
          </Card>

          <Card>
            <h2 className="mb-2 font-bold">Backups</h2>
            {!view.files.length ? <p className="text-[12.5px] text-ink-soft">None recorded yet — the next backup shows here.</p> : (
              <div className="overflow-x-auto">
                <table className="dt">
                  <thead><tr><th>Made</th><th>Kind</th><th className="num">Size</th><th>This PC</th>{view.places.map((p) => <th key={p.id}>{p.label}</th>)}</tr></thead>
                  <tbody>{view.files.map((f) => (
                    <tr key={f.id}>
                      <td>{at(f.madeAt)}</td><td>{KIND_LABEL[f.kind] ?? f.kind}</td><td className="num">{fmtBytes(f.bytes)}</td>
                      <td>{f.onPc ? <Badge tone="blue">Saved</Badge> : <Badge>Removed (14 kept)</Badge>}</td>
                      {view.places.map((p) => <td key={p.id}><CopyCell c={f.copies[p.id]} tz={tz} busy={busy} onRetry={(id) => void retry({ copyId: id })} /></td>)}
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </Card>
        </div>

        <div className="flex flex-col gap-3">
          <TimesCard view={view} canEdit={canEdit} />
          <PassphraseCard locked={view.locked} setAt={view.passphraseSetAt} canEdit={canEdit} onMade={setShown} />
        </div>
      </div>

      {editing && <PlaceModal slot={editing.slot} place={editing.place} gdrive={view.gdrive} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); router.refresh(); }} />}
      {restoring && <RestoreModal view={view} onClose={() => setRestoring(false)} />}
      {shown && <ShownOnce passphrase={shown} onClose={() => setShown(null)} />}
    </div>
  );
}

function PlaceRow({ icon, title, detail, sub, right }: { icon: string; title: React.ReactNode; detail: string; sub: string; right: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
      <div className="grid h-9 w-9 flex-none place-items-center rounded-md border border-line bg-app text-[17px]">{icon}</div>
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        <div className="truncate text-[12.5px] text-ink-soft">{detail}</div>
        <div className="text-[12px] text-ink-soft">{sub}</div>
      </div>
      <div className="text-right">{right}</div>
    </div>
  );
}

function CopyCell({ c, tz, busy, onRetry }: { c: CopyView | undefined; tz: string; busy: string | null; onRetry: (id: number) => void }) {
  if (!c) return <span className="text-ink-soft">—</span>;
  const again = <button type="button" className="ml-1 text-[12px] text-accent" disabled={busy === `r${c.id}`} onClick={() => onRetry(c.id)}>Try again</button>;
  switch (c.status) {
    case "ok": return <span title={c.doneAt ? fmtDateTime(c.doneAt, tz) : undefined}><Badge tone="green">Copied</Badge>{c.encrypted && " 🔒"}</span>;
    case "uploading": return <Badge tone="amber">Copying…</Badge>;
    case "waiting": return <span title={c.error ?? undefined}><Badge tone="amber">{c.offline ? "Waiting for internet" : "Waiting"}</Badge></span>;
    case "failed": return <span><Badge tone="red">Failed</Badge> <span className="text-[12px] text-ink-soft">{c.error}</span>{again}</span>;
    case "skipped": return <span title="A newer backup went instead"><Badge>Skipped — newer one went</Badge></span>;
    case "deleted": return <Badge>Removed (keep time)</Badge>;
    default: return <Badge>{c.status}</Badge>;
  }
}

function TimesCard({ view, canEdit }: { view: PcBackupView; canEdit: boolean }) {
  const router = useRouter();
  const [runAt, setRunAt] = useState(view.runAt ?? "");
  const [runAt2, setRunAt2] = useState(view.runAt2 ?? "");
  const [onQuit, setOnQuit] = useState(view.onQuit);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const r = await savePcBackupTimes({ runAt, runAt2, onQuit });
    setBusy(false);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast("Saved"); router.refresh();
  };
  return (
    <Card className="flex flex-col gap-2.5">
      <h2 className="font-bold">When</h2>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Every day at"><Select value={runAt} disabled={!canEdit} onChange={(e) => setRunAt(e.target.value)}><option value="">Any time</option>{TIMES.map((t) => <option key={t} value={t}>{t}</option>)}</Select></Field>
        <Field label="And at"><Select value={runAt2} disabled={!canEdit || !runAt} onChange={(e) => setRunAt2(e.target.value)}><option value="">—</option>{TIMES.map((t) => <option key={t} value={t}>{t}</option>)}</Select></Field>
      </div>
      <Checkbox label="Also back up when the app is closed (at most once an hour)" checked={onQuit} disabled={!canEdit} onChange={(e) => setOnQuit(e.target.checked)} />
      <p className="rounded-md bg-app px-2.5 py-2 text-[12.5px] text-ink-soft">
        {runAt ? <>PC switched off at {runAt}? It backs up as soon as it starts again.</> : <>Any time = once a day while the app is open.</>} Times are in the shop&apos;s time zone ({view.timeZone}).
      </p>
      {canEdit && <div><Button type="button" variant="secondary" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</Button></div>}
    </Card>
  );
}

function PassphraseCard({ locked, setAt, canEdit, onMade }: { locked: boolean; setAt: Date | null; canEdit: boolean; onMade: (p: string) => void }) {
  const router = useRouter();
  const tz = useTimeZone();
  const [own, setOwn] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = async (on: boolean) => {
    if (!on && !confirm("Stop locking copies? New copies off this PC can then be opened by anyone who can open that place.")) return;
    setBusy(true);
    const r = await setPcBackupPassphrase({ on, own: on ? own : null });
    setBusy(false);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    setAsking(false); setOwn("");
    if (r.data.passphrase && !own) onMade(r.data.passphrase); else toast(on ? "Copies are locked from now on" : "Copies are no longer locked");
    router.refresh();
  };
  return (
    <Card className="flex flex-col gap-2.5">
      <h2 className="font-bold">Lock copies with a passphrase</h2>
      {locked ? <p className="text-[13px]">🔒 On — copies off this PC are locked{setAt && <span className="block text-[12px] text-ink-soft">Set {fmtDateTime(setAt, tz)}</span>}</p>
        : <p className="text-[13px] text-ink-soft">Off — anyone who can open the place can read the copies.</p>}
      <p className="rounded-md bg-app px-2.5 py-2 text-[12.5px] text-ink-soft">Keep the passphrase on paper, away from the PC. Without it a locked copy can&apos;t be opened — not even by us. Copies on this PC itself are never locked.</p>
      {canEdit && (asking ? (
        <div className="flex flex-col gap-2">
          <Field label="Your own passphrase (optional)" hint="Leave empty and one is made for you, shown once"><Input value={own} onChange={(e) => setOwn(e.target.value)} autoComplete="off" /></Field>
          <div className="flex gap-2"><Button type="button" disabled={busy} onClick={() => void set(true)}>{locked ? "Change it" : "Turn on"}</Button><Button type="button" variant="secondary" onClick={() => setAsking(false)}>Cancel</Button></div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" onClick={() => setAsking(true)}>{locked ? "Change passphrase" : "Turn on"}</Button>
          {locked && <Button type="button" variant="secondary" disabled={busy} onClick={() => void set(false)}>Turn off</Button>}
        </div>
      ))}
    </Card>
  );
}

function ShownOnce({ passphrase, onClose }: { passphrase: string; onClose: () => void }) {
  const [done, setDone] = useState(false);
  return (
    <Modal title="Your backup passphrase" onClose={() => { if (done) onClose(); }}>
      <div className="flex flex-col gap-3 p-4 text-[13.5px]">
        <p>Write this down and keep it away from the PC. It is shown <b>only now</b>. Without it a locked copy can&apos;t be opened.</p>
        <div className="rounded-md border border-dashed border-line bg-app px-3 py-2.5 text-center font-mono text-[19px] font-semibold tracking-wide">{passphrase}</div>
        <div><Button type="button" variant="secondary" onClick={() => void navigator.clipboard.writeText(passphrase).then(() => toast("Copied"))}>Copy</Button></div>
        <Checkbox label="I have written it down" checked={done} onChange={(e) => setDone(e.target.checked)} />
        <div className="flex justify-end"><Button type="button" disabled={!done} onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  );
}

/** Restore from a file, or from a copy in one of the places: fetched here, then the app asks before replacing anything. */
function RestoreModal({ view, onClose }: { view: PcBackupView; onClose: () => void }) {
  const tz = useTimeZone();
  const places = view.places.map((p) => ({ p, files: view.files.filter((f) => f.copies[p.id]?.status === "ok") }));
  const [at, setAt] = useState(places[0]?.p.id ?? 0);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cur = places.find((x) => x.p.id === at);
  const fromFile = () => { const b = bridgeOf(); if (!b) { setError(OLD_APP); return; } void b.restore(); onClose(); };
  const fromPlace = async (copyId: number) => {
    const b = bridgeOf();
    if (!b?.restoreFile) { setError(OLD_APP); return; }
    setBusy(copyId); setError(null);
    const r = await fetchPcBackupCopy({ copyId });
    const started = r.ok && (await b.restoreFile(r.data.file));
    setBusy(null);
    if (!r.ok) setError(r.error.message); else if (!started) setError("The app couldn't start the restore — try again"); else onClose();
  };
  return (
    <Modal title="Restore a backup" onClose={onClose} width="w-[560px]">
      <div className="flex flex-col gap-3 p-4 text-[13.5px]">
        <p className="text-ink-soft">This puts the shop back as it was when the backup was made. The app saves today&apos;s data first, and asks before it replaces anything.</p>
        {error && <p role="alert" className="rounded-md bg-stop/10 px-3 py-2 text-[13px] text-stop">{error}</p>}
        <div className="flex items-center gap-3 rounded-lg border border-line px-3 py-2.5">
          <span className="min-w-0 flex-1"><b className="block">From this PC or a USB drive</b><span className="text-[12.5px] text-ink-soft">Choose the backup file</span></span>
          <Button type="button" variant="secondary" onClick={fromFile}>Choose the file…</Button>
        </div>
        {cur && <div className="flex flex-col gap-2 rounded-lg border border-line px-3 py-2.5">
          {places.length > 1
            ? <Field label="From"><Select value={at} onChange={(e) => setAt(Number(e.target.value))}>{places.map(({ p }) => <option key={p.id} value={p.id}>{p.label}</option>)}</Select></Field>
            : <b>From {cur.p.label}</b>}
          {!cur.files.length ? <p className="text-[12.5px] text-ink-soft">No copies there yet.</p> : (
            <ul className="max-h-[260px] overflow-y-auto">
              {cur.files.map((f) => { const c = f.copies[cur.p.id]!; return (
                <li key={f.id} className="flex items-center gap-3 border-t border-line py-1.5">
                  <span className="min-w-0 flex-1">{fmtDateTime(f.madeAt, tz)} <span className="text-ink-soft">· {fmtBytes(f.bytes)}{c.encrypted && " · 🔒 locked"}</span></span>
                  <Button type="button" variant="secondary" disabled={busy != null} onClick={() => void fromPlace(c.id)}>{busy === c.id ? "Getting it…" : "Restore"}</Button>
                </li>); })}
            </ul>)}
        </div>}
      </div>
    </Modal>
  );
}

type Form = {
  kind: PlaceKind; preset: string; endpoint: string; projectUrl: string; region: string; bucket: string; prefix: string; accessKeyId: string; secret: string; pathStyle: boolean; folderPath: string;
  keepDays: number; keepMonthly: number;
};

function PlaceModal({ slot, place, gdrive, onClose, onSaved }: { slot: number; place: PlaceView | null; gdrive: boolean; onClose: () => void; onSaved: () => void }) {
  const f0 = place?.form;
  const [step, setStep] = useState<1 | 2>(place ? 2 : 1);
  const [g, setG] = useState<GdriveSignIn>({ state: "none" }); // a Google sign-in under way
  const [f, setF] = useState<Form>({
    kind: place?.kind ?? (gdrive ? "gdrive" : "supabase"), preset: f0?.preset ?? "r2", endpoint: f0?.endpoint ?? "", projectUrl: f0?.projectUrl ?? "", region: f0?.region ?? "", bucket: f0?.bucket ?? (place ? "" : "backups"),
    prefix: f0?.prefix ?? "", accessKeyId: f0?.accessKeyId ?? "", secret: "", pathStyle: f0?.pathStyle ?? true, folderPath: f0?.folderPath ?? "",
    keepDays: place?.keepDays ?? 30, keepMonthly: place?.keepMonthly ?? 12,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (p: Partial<Form>) => { setF((x) => ({ ...x, ...p })); setResult(null); };
  const preset = STORAGE_PRESETS.find((p) => p.key === f.preset);
  const input = () => ({ slot, ...f, secret: f.secret || null });
  const signedIn = g.state === "done" && g.slot === slot;
  const close = () => { if (g.state !== "none") void cancelPcGdrive({}); onClose(); };
  // while the browser is at Google: ask every 2 s how it went
  useEffect(() => {
    if (g.state !== "waiting") return;
    const t = setInterval(() => {
      void pcGdriveState({}).then((r) => { if (r.ok && r.data.state !== "waiting") { setG(r.data); setResult(r.data.state === "error" ? { ok: false, text: r.data.error } : null); } });
    }, 2000);
    return () => clearInterval(t);
  }, [g.state]);
  const signIn = async () => {
    setBusy("google"); setResult(null);
    const r = await startPcGdrive({ slot, hint: place?.drive?.account || null });
    setBusy(null);
    if (!r.ok) { setResult({ ok: false, text: r.error.message }); return; }
    setG({ state: "waiting", slot });
    window.open(r.data.url, "_blank", "noopener"); // the desktop app opens it in the PC's own browser
  };
  const test = async () => {
    setBusy("test");
    const r = await testPcBackupPlace(input());
    setBusy(null);
    setResult(r.ok ? { ok: true, text: "Test passed — saved, read back and deleted a test file there." } : { ok: false, text: r.error.message });
  };
  const save = async () => {
    setBusy("save");
    const r = await savePcBackupPlace(input());
    setBusy(null);
    if (!r.ok) { setResult({ ok: false, text: r.error.message }); return; }
    setG({ state: "none" });
    toast("Saved — the newest backup is being copied there"); onSaved();
  };
  const kinds: Array<{ k: PlaceKind; title: string; text: string; off?: string }> = [
    { k: "gdrive", title: "Google Drive", text: "Sign in with Google. The app sees only the files it makes — nothing else in your Drive.", off: gdrive ? undefined : "Not ready on this PC yet. Use the app menu Company › Sync company details, then open this page again." },
    { k: "supabase", title: "Supabase", text: "Your own Supabase project — the backup file goes into a private Storage bucket" },
    { k: "s3", title: "S3-compatible store", text: "Cloudflare R2, AWS S3, Backblaze B2, Wasabi, DigitalOcean Spaces, MinIO" },
    { k: "folder", title: "Folder", text: "A USB drive, a network folder, or a Google Drive / OneDrive / Dropbox folder on this PC" },
  ];
  const keep = (
    <div className="grid grid-cols-2 gap-2">
      <Field label="Keep daily copies for"><Select value={f.keepDays} onChange={(e) => set({ keepDays: Number(e.target.value) })}>{KEEP_DAYS_CHOICES.map((d) => <option key={d} value={d}>{keepLabel(d)}</option>)}</Select></Field>
      <Field label="And a monthly copy for"><Select value={f.keepMonthly} onChange={(e) => set({ keepMonthly: Number(e.target.value) })}>{KEEP_MONTHLY_CHOICES.map((m) => <option key={m} value={m}>{monthlyLabel(m)}</option>)}</Select></Field>
    </div>
  );
  const keys = (
    <div className="grid grid-cols-2 gap-2">
      <Field label={f.kind === "supabase" ? "S3 access key ID" : "Access key ID"}><Input value={f.accessKeyId} onChange={(e) => set({ accessKeyId: e.target.value })} autoComplete="off" /></Field>
      <Field label={f.kind === "supabase" ? "S3 secret" : "Secret"} hint={place && place.kind !== "folder" ? "Leave empty to keep the saved one" : undefined}><Input type="password" value={f.secret} onChange={(e) => set({ secret: e.target.value })} autoComplete="new-password" /></Field>
    </div>
  );
  return (
    <Modal title={<span className="flex w-full justify-between">{place ? `Edit — ${place.label}` : "Add a place for backups"}<span className="font-normal text-ink-soft">{step} of 2</span></span>} onClose={close} width="w-[560px]">
      <div className="flex flex-col gap-2.5 p-4 text-[13.5px]">
        {step === 1 ? kinds.map((k) => (
          <button key={k.k} type="button" disabled={!!k.off} onClick={() => set({ kind: k.k })} className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 text-left disabled:opacity-50 ${f.kind === k.k ? "border-accent bg-accent/10 ring-1 ring-accent" : "border-line"}`}>
            <span className="grid h-9 w-9 flex-none place-items-center rounded-md border border-line bg-white text-[17px]">{ICON[k.k]}</span>
            <span><b className="block">{k.title}</b><span className="text-[12.5px] text-ink-soft">{k.off ?? k.text}</span></span>
          </button>
        )) : f.kind === "gdrive" ? (<>
          {signedIn || place?.drive ? (
            <div className="flex flex-col gap-1.5 rounded-md border border-line px-3 py-2.5">
              {signedIn && <div className="flex flex-wrap gap-x-4 text-[12.5px] text-accent"><span>✓ Signed in</span><span>✓ Folder made</span><span>✓ Test file saved and read back</span></div>}
              <div className="grid grid-cols-[80px_1fr] gap-y-1 text-[13px]">
                <span className="text-ink-soft">Account</span><b>{signedIn ? g.email : place?.drive?.account}</b>
                <span className="text-ink-soft">Folder</span><span>My Drive › {(signedIn ? g.folder : place?.drive?.folder ?? "").replace(" / ", " › ")}</span>
                {(signedIn || place?.drive?.used != null) && <><span className="text-ink-soft">Space</span><span>{signedIn ? space(g) : space(place!.drive!)}</span></>}
              </div>
              <div><Button type="button" variant="secondary" disabled={!!busy || g.state === "waiting"} onClick={() => void signIn()}>{place || signedIn ? "Sign in again" : "Sign in with Google"}</Button></div>
            </div>
          ) : (
            <div className="flex flex-col items-start gap-2 rounded-md border border-line px-3 py-3">
              <ol className="ml-5 flex list-decimal flex-col gap-1 text-[13px]">
                <li className={g.state === "waiting" ? "text-ink-soft" : "font-semibold"}>Press <b>Sign in with Google</b>. Your browser opens Google&apos;s own page.</li>
                <li className={g.state === "waiting" ? "font-semibold" : "text-ink-soft"}>Choose your Google account and press <b>Continue</b> or <b>Allow</b>.</li>
                <li className="text-ink-soft">Come back here and press <b>Save</b>.</li>
              </ol>
              <Button type="button" disabled={!!busy || g.state === "waiting"} onClick={() => void signIn()}>{g.state === "waiting" ? "Waiting for Google…" : "Sign in with Google"}</Button>
              <p className="text-[12.5px] text-ink-soft">{g.state === "waiting" ? <>Browser didn&apos;t open? <button type="button" className="text-accent" onClick={() => void signIn()}>Open it again</button></> : <>No password is typed into this app.</>}</p>
            </div>
          )}
          {keep}
          <p className="rounded-md bg-app px-2.5 py-2 text-[12.5px] text-ink-soft">Copies go to <b>My Drive › Quikpair backups</b>. The app can see only the files it makes there. Turn on <b>Lock copies with a passphrase</b> too — anyone who opens this Drive could otherwise read your sales.</p>
        </>) : f.kind === "folder" ? (<>
          <Field label="Folder">
            <div className="flex gap-2"><Input className="flex-1" value={f.folderPath} onChange={(e) => set({ folderPath: e.target.value })} placeholder="D:\Backups" />
              <Button type="button" variant="secondary" onClick={() => { const b = bridgeOf(); if (b) void b.folder("pick").then((d) => d && set({ folderPath: d })); else toast(OLD_APP, "error"); }}>Choose…</Button></div>
          </Field>
          <p className="rounded-md bg-app px-2.5 py-2 text-[12.5px] text-ink-soft">A USB drive that is unplugged at backup time: the copy waits and goes when it is back. A Google Drive / OneDrive / Dropbox folder: their own app uploads it.</p>
          {keep}
        </>) : f.kind === "supabase" ? (<>
          <Field label="Project URL" hint="Project Settings › API, like https://abcd1234.supabase.co"><Input value={f.projectUrl} onChange={(e) => set({ projectUrl: e.target.value })} placeholder="https://abcd1234.supabase.co" /></Field>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Region"><Input value={f.region} onChange={(e) => set({ region: e.target.value })} placeholder="ap-south-1" /></Field>
            <Field label="Bucket"><Input value={f.bucket} onChange={(e) => set({ bucket: e.target.value })} /></Field>
            <Field label="Folder"><Input value={f.prefix} onChange={(e) => set({ prefix: e.target.value })} placeholder="shop-pc" /></Field>
          </div>
          {keys}
          <p className="rounded-md bg-app px-2.5 py-2 text-[12.5px] text-ink-soft">In Supabase: <b>Storage › New bucket</b> (keep it <b>private</b>), then <b>Project Settings › Storage › S3 Connection</b> → turn it on → <b>New access key</b>. Region is the project&apos;s region. Only a Storage key — never the service-role key or the database password. The free plan has 1 GB.</p>
          {keep}
        </>) : (<>
          <Field label="Provider"><Select value={f.preset} onChange={(e) => { const p = STORAGE_PRESETS.find((x) => x.key === e.target.value); set({ preset: e.target.value, pathStyle: p?.pathStyle ?? true, region: f.region || p?.region || "" }); }}>
            {STORAGE_PRESETS.filter((p) => p.key !== "supabase").map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </Select></Field>
          <Field label="Endpoint" hint={preset?.hint}><Input value={f.endpoint} onChange={(e) => set({ endpoint: e.target.value })} placeholder={preset?.endpoint} /></Field>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Region"><Input value={f.region} onChange={(e) => set({ region: e.target.value })} placeholder={preset?.region} /></Field>
            <Field label="Bucket"><Input value={f.bucket} onChange={(e) => set({ bucket: e.target.value })} /></Field>
            <Field label="Folder"><Input value={f.prefix} onChange={(e) => set({ prefix: e.target.value })} placeholder="shop-pc" /></Field>
          </div>
          {keys}
          {keep}
        </>)}
        {result && <div className={`rounded-md px-3 py-2 text-[13px] ${result.ok ? "bg-accent/10 text-accent" : "bg-stop/10 text-stop"}`}>{result.ok ? "✓ " : ""}{result.text}</div>}
      </div>
      <div className="flex items-center gap-2 border-t border-line px-4 py-3">
        {step === 2 && (f.kind !== "gdrive" || signedIn || place?.kind === "gdrive") && <Button type="button" variant="secondary" disabled={!!busy} onClick={() => void test()}>{busy === "test" ? "Testing…" : "Test"}</Button>}
        <span className="flex-1" />
        {step === 2 && !place && <Button type="button" variant="secondary" onClick={() => { if (g.state !== "none") { void cancelPcGdrive({}); setG({ state: "none" }); } setStep(1); setResult(null); }}>Back</Button>}
        {step === 1 ? <Button type="button" onClick={() => setStep(2)}>Next</Button>
          : <Button type="button" disabled={!!busy || (f.kind === "gdrive" && !signedIn && place?.kind !== "gdrive")} onClick={() => void save()}>{busy === "save" ? "Saving…" : f.kind === "gdrive" && !place ? "Save and copy the newest backup" : "Save"}</Button>}
      </div>
    </Modal>
  );
}
