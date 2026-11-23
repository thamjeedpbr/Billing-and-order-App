"use client";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { checkSizeNow, moveToBiggerDatabase, saveBusinessLimits, trimLogNow } from "@/lib/services/db-size-actions";
import { DatabaseHelpPanel } from "./DatabaseHelpPanel";
import { SizeBar, fmtBytes } from "./SizeBar";

export type MainSizeState = {
  owner: number;
  mainBytes: number | null; estimated: boolean; logBytes: number | null; checkedAt: string | null;
  limitMb: number | null; logLimitMb: number | null; defaultLimitMb: number | null; defaultLogLimitMb: number | null; keepDays: number;
  lastTrim: string | null;
  /** its log is in this database (no log database, or a stopped one) */
  logHere: boolean;
  /** an own cloud database that is ready: "Move to a bigger database" */
  canMove: boolean;
};

/**
 * Super admin › business › Data › Main database: its size against the limit (docs/29 §5a), the limits, Check now,
 * Clean up, and Move to a bigger database. Owner 0 = the control database (Databases page).
 */
export function MainDatabaseSize({ s }: { s: MainSizeState }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const [move, setMove] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const limit = s.limitMb ?? s.defaultLimitMb;
  const logLimit = s.logLimitMb ?? s.defaultLogLimitMb;
  const share = limit && s.mainBytes != null ? s.mainBytes / (limit * 1024 * 1024) : 0;

  const check = async () => {
    setBusy("check");
    const r = await checkSizeNow({ owner: s.owner });
    setBusy(null);
    if (r.ok) toast(r.data.error ? `Measured, with a problem: ${r.data.error}` : `Measured: ${r.data.mainMb ?? "?"} MB${r.data.trimmed.length ? ` · old log lines removed (${r.data.trimmed.join(" – ")})` : ""}`, r.data.error ? "error" : undefined);
    else toast(r.error.message, "error");
    router.refresh();
  };
  const save = async (fd: FormData) => {
    setErr({}); setBusy("limits");
    const r = await saveBusinessLimits({ businessId: s.owner, limitMb: fd.get("limitMb"), logLimitMb: fd.get("logLimitMb") });
    setBusy(null);
    if (!r.ok) { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    toast("Limits saved"); setEdit(false); router.refresh();
  };
  const trim = async () => {
    if (!(await ask({ title: "Remove old log lines now?", message: `The oldest log lines in this database go until they are under 80% of ${logLimit} MB — never the last ${s.keepDays} days. They are saved to a file first. The database file doesn't shrink; the space is reused.`, confirmLabel: "Remove old lines", danger: true }))) return;
    setBusy("trim");
    const r = await trimLogNow({ owner: s.owner, where: "main" });
    setBusy(null);
    if (r.ok) toast(r.data.lines ? `${r.data.lines.toLocaleString("en-IN")} lines removed (${r.data.removed.join(" – ")}), about ${r.data.freedMb} MB` : "Nothing to remove"); else toast(r.error.message, "error");
    router.refresh();
  };
  const moveIt = async (fd: FormData) => {
    if (!(await ask({ title: "Move to the new database?", message: "The business is paused while everything is copied (a few minutes for a big one). Counts are checked table by table, and only then does it open the new address. The old database is left as it is.", confirmLabel: "Move", danger: false }))) return;
    setErr({}); setBusy("move");
    const r = await moveToBiggerDatabase({ businessId: s.owner, databaseUrl: fd.get("databaseUrl"), directUrl: fd.get("directUrl") || null });
    setBusy(null);
    if (!r.ok) { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    toast(`Moved: ${r.data.rows.toLocaleString("en-IN")} rows in ${r.data.tables} tables, now on ${r.data.host}`); setMove(false); router.refresh();
  };

  return (
    <div className="mt-3 border-t border-line-soft pt-3 text-[13.5px]">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
        <div className="sm:col-span-2"><dt className="text-[12px] text-ink-soft">Size</dt><dd><SizeBar bytes={s.mainBytes} limitMb={limit} estimated={s.estimated} /></dd></div>
        <div><dt className="text-[12px] text-ink-soft">System log in it</dt><dd>{s.logBytes == null ? "—" : s.logHere ? <SizeBar bytes={s.logBytes} limitMb={logLimit} compact /> : fmtBytes(s.logBytes)}</dd></div>
        <div><dt className="text-[12px] text-ink-soft">Measured</dt><dd>{s.checkedAt ?? "Not yet"}</dd></div>
      </dl>
      {s.lastTrim && <p className="mt-1.5 text-[12.5px] text-ink-soft">Last automatic removal of old log lines: {s.lastTrim}</p>}
      {share >= 0.8 && (
        <p className="mt-2 rounded-md bg-stop-soft px-2.5 py-1.5 text-[12.5px] text-stop">
          {share >= 0.95 ? "Full" : "Getting full"}: nothing is removed by itself. {s.logHere && s.owner > 0 ? "Best first: give it a log database (below) — the log grows fastest. " : ""}Or clean up housekeeping data{s.canMove ? ", or move it to a bigger database" : ""}.
        </p>
      )}

      {edit ? (
        <form action={save} className="mt-3 flex flex-wrap items-end gap-3 rounded-md border border-line p-3">
          <Field label="Main database limit (MB)" hint={s.defaultLimitMb ? `Empty = the default, ${s.defaultLimitMb} MB` : "Empty = the default (none set)"} error={err.limitMb}><Input name="limitMb" inputMode="numeric" defaultValue={s.limitMb ?? ""} className="w-40" /></Field>
          {s.logHere && <Field label="Log lines in it: remove the oldest above (MB)" hint={s.defaultLogLimitMb ? `Empty = the default, ${s.defaultLogLimitMb} MB` : "Empty = no limit"} error={err.logLimitMb}><Input name="logLimitMb" inputMode="numeric" defaultValue={s.logLimitMb ?? ""} className="w-40" /></Field>}
          <div className="flex gap-2"><Button type="submit" disabled={!!busy}>{busy === "limits" ? "Saving…" : "Save"}</Button><Button type="button" variant="ghost" onClick={() => setEdit(false)}>Cancel</Button></div>
        </form>
      ) : (
        <p className="mt-2 text-[12.5px] text-ink-soft">
          <b className="font-semibold text-ink">Limit:</b> {limit ? `${limit} MB${s.limitMb == null ? " (the default)" : ""} · warns at 80%, never removes anything` : "none — set one to be warned before it fills up"}
          {s.logHere && <> · <b className="font-semibold text-ink">Log lines:</b> {logLimit ? `oldest removed above ${logLimit} MB, keeping ${s.keepDays} days` : "kept"}</>}
          {" "}<button type="button" className="font-semibold text-accent hover:underline" onClick={() => setEdit(true)}>Change</button>
        </p>
      )}

      {move ? (
        <form action={moveIt} className="mt-3 flex flex-col gap-2 rounded-md border border-line p-3">
          <div className="text-[12.5px] font-semibold">Move to a bigger database</div>
          <p className="text-[12.5px] text-ink-soft">An empty PostgreSQL database (15 or newer). Everything is copied, checked, then the business opens it. The old one is left untouched.</p>
          <div><DatabaseHelpPanel /></div>
          <Field label="New PostgreSQL address" error={err.databaseUrl}><Input name="databaseUrl" className="font-mono" autoComplete="off" spellCheck={false} required /></Field>
          <Field label="Direct address (optional)" hint="If the address above is a pooler — used for the copy and updates" error={err.directUrl}><Input name="directUrl" className="font-mono" autoComplete="off" spellCheck={false} /></Field>
          <div className="flex gap-2"><Button type="submit" disabled={!!busy}>{busy === "move" ? "Moving…" : "Move"}</Button><Button type="button" variant="ghost" onClick={() => setMove(false)}>Cancel</Button></div>
        </form>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" variant="secondary" disabled={!!busy} onClick={() => void check()}>{busy === "check" ? "Measuring…" : "Check size now"}</Button>
          {s.owner > 0 && <Link href={`/admin/businesses/${s.owner}/cleanup`} className="inline-flex h-9 items-center rounded-lg border border-line bg-white px-3 text-[13.5px] font-semibold hover:bg-zebra">Clean up…</Link>}
          {s.logHere && logLimit != null && <Button type="button" variant="secondary" disabled={!!busy} onClick={() => void trim()}>{busy === "trim" ? "Removing…" : "Remove old log lines now"}</Button>}
          {s.canMove && <Button type="button" variant="secondary" disabled={!!busy} onClick={() => setMove(true)}>Move to a bigger database</Button>}
        </div>
      )}
      {confirmDialog}
    </div>
  );
}
