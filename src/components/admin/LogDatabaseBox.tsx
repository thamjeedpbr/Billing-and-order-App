"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import type { ActionResult } from "@/lib/validation/common";
import {
  copyOldLogLines, copyOlderLogLines, forgetLogDatabase, moveLogLinesBack, moveWaitingLogLines, setUpLogDatabase, skipOldLogLines, startLogDatabase,
  stopUsingLogDatabase, testLogDatabase, updateLogDatabase,
} from "@/lib/services/log-db-actions";
import { saveLogDatabaseLimits, trimLogNow } from "@/lib/services/db-size-actions";
import { DatabaseHelpPanel } from "./DatabaseHelpPanel";
import { Pill } from "./ui";
import { SizeBar } from "./SizeBar";

/** What the server worked out (log-databases.ts logDatabaseState), with dates already in words. */
export type LogBoxState = {
  owner: number;
  row: { host: string | null; status: string; schemaVersion: number; lastError: string | null; lastErrorAt: string | null; since: string;
    limitMb: number | null; keepDays: number; exportBeforeTrim: boolean; full: boolean; defaultLimitMb: number | null } | null;
  current: number;
  log: { lines: number; sizeBytes: number; oldest: string | null; newest: string | null; months: number } | null;
  unreachable: string | null;
  oldCopy: { host: string | null; copied: number; left: number | null; unreachable: string | null } | null;
  waiting: number;
  inMain: number;
  mainError: string | null;
};

const STATUS: Record<string, [("blue" | "soft" | "redsoft" | "grey"), string]> = {
  ready: ["blue", "In use"], provisioning: ["soft", "Setting up"], failed: ["redsoft", "Set-up failed"],
  needs_attention: ["redsoft", "Needs an update"], stopped: ["grey", "Stopped"],
};
export const bytes = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${Math.round(n / 1024 ** 2)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const count = (n: number) => n.toLocaleString("en-IN");

/**
 * Super admin › Log database (docs/29 §5): where an owner's system log goes — a business (its Data tab) or 0, the
 * platform (Databases › Platform log database). Set up, test, update, change address, move waiting lines, copy the
 * older lines across, export, stop / start, remove.
 */
export function LogDatabaseBox({ state }: { state: LogBoxState }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState(false);
  const [err, setErr] = useState<string[] | undefined>();
  const [limits, setLimits] = useState(false);
  const [limErr, setLimErr] = useState<Record<string, string[]>>({});
  const { owner, row } = state;
  const who = owner === 0 ? "the platform" : "this business";

  async function run<T>(key: string, fn: () => Promise<ActionResult<T>>, ok: (d: T) => string) {
    setBusy(key);
    const r = await fn();
    setBusy(null);
    if (r.ok) toast(ok(r.data)); else toast(r.error.message, "error");
    router.refresh();
    return r;
  }

  const test = async (fd: FormData | null) => {
    const databaseUrl = String(fd?.get("databaseUrl") ?? "");
    setErr(undefined);
    const r = await run("test", () => testLogDatabase({ owner, databaseUrl }), (d) => d.fresh ? `Works — an empty database on ${d.host} (PostgreSQL ${d.version})` : `Works — it already holds ${who}'s log (${d.host})`);
    if (!r.ok) setErr(r.error.fieldErrors?.databaseUrl);
    return r;
  };
  const save = async (fd: FormData) => {
    const databaseUrl = String(fd.get("databaseUrl") ?? "");
    setErr(undefined);
    if (row) {
      const t = await testLogDatabase({ owner, databaseUrl });
      if (!t.ok) { setErr(t.error.fieldErrors?.databaseUrl); toast(t.error.message, "error"); return; }
      const moved = !t.data.fresh;
      if (!(await ask({
        title: moved ? "Use the new address?" : "Start a new log database?",
        message: moved
          ? "It already holds this log — from the next save, lines go to the new address."
          : "This is a new, empty database. From the next save, new lines go there, and the lines in the current log database are copied across, oldest first — a large log takes a few runs of Copy the rest. The current database is only read, never changed.",
        confirmLabel: moved ? "Change address" : "Use the new database", danger: !moved,
      }))) return;
    }
    const r = await run("save", () => setUpLogDatabase({ owner, databaseUrl }), (d) => `Log database ready on ${d.host}${d.copy?.copied ? d.copy.done ? ` — ${count(d.copy.copied)} old lines copied across` : ` — ${count(d.copy.copied)} old lines copied, ${count(d.copy.left)} to go` : ""}`);
    if (r.ok) setForm(false); else setErr(r.error.fieldErrors?.databaseUrl);
  };
  const stop = async () => {
    if (!(await ask({ title: "Stop using the log database?", message: `New log lines for ${who} go to the main database again. What is already in the log database stays there and is still shown.`, confirmLabel: "Stop", danger: true }))) return;
    await run("stop", () => stopUsingLogDatabase({ owner }), () => "Stopped — new lines go to the main database");
  };
  const remove = async () => {
    if (!(await ask({ title: "Remove the log database?", message: "Its address is forgotten: the lines in it are no longer shown or exported from here (they stay in that database). Export it first if you need them.", confirmLabel: "Remove", danger: true }))) return;
    await run("remove", () => forgetLogDatabase({ owner }), () => "Log database removed");
  };
  const copy = async () => {
    if (!(await ask({ title: `Copy ${count(state.inMain)} older lines?`, message: "They are copied into the log database, then removed from the main database once the log database has them. A large log takes a few runs; it is safe to stop and run again.", confirmLabel: "Copy across", danger: false }))) return;
    await run("copy", () => copyOlderLogLines({ owner }), (d) => d.left ? `${count(d.moved)} copied — ${count(d.left)} still to copy: run it again` : `${count(d.moved)} copied — all older lines are in the log database`);
  };

  const copyOld = () => run("copyOld", () => copyOldLogLines({ owner }), (d) => d.done ? `${count(d.copied)} copied — the old log is all across` : `${count(d.copied)} copied — ${count(d.left)} still to copy: run it again`);
  const leaveOld = async () => {
    if (!(await ask({ title: "Leave the old lines where they are?", message: `The ${state.oldCopy?.left != null ? count(state.oldCopy.left) + " " : ""}lines not yet copied stay in the old log database and are no longer shown or exported from here. Export them from that database first if you need them.`, confirmLabel: "Leave them", danger: true }))) return;
    await run("leaveOld", () => skipOldLogLines({ owner }), () => "The old log database is left as it is");
  };
  const moveBack = async () => {
    if (!(await ask({ title: `Move ${count(state.log?.lines ?? 0)} lines back?`, message: `They are copied into the main database, then removed from the log database once the main database has them. A large log takes a few runs; it is safe to stop and run again. Afterwards the log database is empty and can be removed.`, confirmLabel: "Move back", danger: false }))) return;
    await run("moveBack", () => moveLogLinesBack({ owner }), (d) => d.left ? `${count(d.moved)} moved back — ${count(d.left)} still in the log database: run it again` : `${count(d.moved)} moved back — the log database is empty`);
  };

  const saveLimits = async (fd: FormData) => {
    setLimErr({});
    const r = await run("limits", () => saveLogDatabaseLimits({ owner, limitMb: fd.get("limitMb"), keepDays: fd.get("keepDays"), exportBeforeTrim: fd.get("exportBeforeTrim") === "on" }), () => "Limits saved");
    if (r.ok) setLimits(false); else setLimErr(r.error.fieldErrors ?? {});
  };
  const trim = async () => {
    if (!(await ask({ title: "Remove the oldest months now?", message: `The oldest months go until the log database is under 80% of its limit — never the last ${row?.keepDays ?? 90} days.${row?.exportBeforeTrim ? " Each month is saved to a file first." : " They are not saved anywhere first."}`, confirmLabel: "Remove oldest months", danger: true }))) return;
    await run("trim", () => trimLogNow({ owner, where: "log" }), (d) => d.removed.length ? `Removed ${d.removed.join(", ")} — ${d.freedMb} MB freed` : "Nothing to remove: everything left is inside the keep window or under the limit");
  };
  const limit = row ? row.limitMb ?? row.defaultLimitMb : null;
  const behind = !!row && row.status !== "stopped" && (row.schemaVersion < state.current || row.status !== "ready");
  const pill = row ? STATUS[row.status] ?? (["grey", row.status] as const) : null;
  const addressForm = (
    <form action={save} className="mt-3 flex flex-col gap-2 rounded-md border border-line p-3">
      <div className="text-[12.5px] font-semibold">{row ? "Change log database" : "Set up a log database"}</div>
      <p className="text-[12.5px] text-ink-soft">An empty PostgreSQL database (15 or newer) of its own — never a main database. Its tables are created here. The same address again, after a move or a new password, keeps the log.</p>
      <div><DatabaseHelpPanel pooler={false} /></div>
      <Field label="PostgreSQL address" error={err}><Input name="databaseUrl" className="font-mono" autoComplete="off" spellCheck={false} required /></Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!!busy}>{busy === "save" ? "Setting up…" : row ? "Use this address" : "Set up"}</Button>
        <Button type="button" variant="secondary" disabled={!!busy} onClick={(e) => void test(new FormData(e.currentTarget.form!))}>{busy === "test" ? "Testing…" : "Test connection"}</Button>
        <Button type="button" variant="ghost" onClick={() => { setForm(false); setErr(undefined); }}>Cancel</Button>
      </div>
    </form>
  );

  return (
    <section className="rounded-[10px] border border-line bg-white px-3.5 pb-3.5">
      <div className="flex flex-wrap items-center gap-2 pt-3 pb-2">
        <b className="text-[14.5px]">Log database</b>
        {pill && <Pill tone={pill[0]}>{pill[1]}</Pill>}
        {row && state.log && <a className="ml-auto text-[13px] font-medium text-accent hover:underline" href={`/api/admin/export-log/${owner}`}>⬇ Export log (.csv.gz)</a>}
      </div>

      {!row ? (
        <p className="text-[13px] text-ink-soft">
          The system log of {who} is kept in its main database{state.inMain ? ` (${count(state.inMain)} lines)` : ""}. A log database of its own keeps the main one small,
          and old lines can then be cleared by size without touching bills or stock.
        </p>
      ) : (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 border-t border-line-soft pt-3 text-[13.5px] sm:grid-cols-4">
          <div className="min-w-0"><dt className="text-[12px] text-ink-soft">Host</dt><dd className="truncate font-mono text-[12.5px]">{row.host ?? "—"}</dd></div>
          <div><dt className="text-[12px] text-ink-soft">Version</dt><dd className={row.schemaVersion < state.current ? "text-stop" : ""}>{row.schemaVersion} of {state.current}</dd></div>
          <div><dt className="text-[12px] text-ink-soft">Lines</dt><dd>{state.log ? count(state.log.lines) : "—"}</dd></div>
          <div><dt className="text-[12px] text-ink-soft">Size</dt><dd>{state.log ? <SizeBar bytes={state.log.sizeBytes} limitMb={limit} /> : "—"}</dd></div>
          <div><dt className="text-[12px] text-ink-soft">Oldest line</dt><dd>{state.log?.oldest ?? "—"}</dd></div>
          <div><dt className="text-[12px] text-ink-soft">Last write</dt><dd>{state.log?.newest ?? "—"}</dd></div>
          <div><dt className="text-[12px] text-ink-soft">Months</dt><dd>{state.log?.months ?? "—"}</dd></div>
          <div><dt className="text-[12px] text-ink-soft">Waiting</dt><dd className={state.waiting ? "font-semibold text-stop" : ""}>{count(state.waiting)}</dd></div>
          <div><dt className="text-[12px] text-ink-soft">In use since</dt><dd>{row.since}</dd></div>
        </dl>
      )}

      {row && (limits ? (
        <form action={saveLimits} className="mt-3 flex flex-wrap items-end gap-3 rounded-md border border-line p-3">
          <Field label="Remove the oldest months above (MB)" hint={row.defaultLimitMb ? `Empty = the default, ${row.defaultLimitMb} MB` : "Empty = no limit"} error={limErr.limitMb}><Input name="limitMb" inputMode="numeric" defaultValue={row.limitMb ?? ""} className="w-40" /></Field>
          <Field label="Always keep (days)" error={limErr.keepDays}><Input name="keepDays" inputMode="numeric" defaultValue={row.keepDays} className="w-28" required /></Field>
          <label className="flex h-9 items-center gap-2 text-[13px]"><input type="checkbox" name="exportBeforeTrim" defaultChecked={row.exportBeforeTrim} /> Save each month to a file first</label>
          <div className="flex gap-2"><Button type="submit" disabled={!!busy}>{busy === "limits" ? "Saving…" : "Save"}</Button><Button type="button" variant="ghost" onClick={() => setLimits(false)}>Cancel</Button></div>
        </form>
      ) : (
        <p className="mt-2 text-[12.5px] text-ink-soft">
          <b className="font-semibold text-ink">Auto-remove:</b>{" "}
          {limit ? `oldest months over ${limit} MB${row.limitMb == null ? " (the default)" : ""} · always keep ${row.keepDays} days · ${row.exportBeforeTrim ? "saved to a file first" : "not saved first"}` : `off — no limit set · keeps ${row.keepDays} days`}
          {" "}<button type="button" className="font-semibold text-accent hover:underline" onClick={() => setLimits(true)}>Change</button>
        </p>
      ))}
      {row?.full && <p className="mt-2 rounded-md bg-stop-soft px-2.5 py-1.5 text-[12.5px] font-semibold text-stop">Log database full: the last {row.keepDays} days alone are over its limit. Raise the limit, keep fewer days, or move it to a bigger database.</p>}
      {state.unreachable && <p className="mt-2 rounded-md bg-stop-soft px-2.5 py-1.5 text-[12.5px] text-stop">Can&apos;t reach the log database: {state.unreachable}</p>}
      {row?.lastError && !state.unreachable && <p className="mt-2 rounded-md bg-stop-soft px-2.5 py-1.5 text-[12.5px] text-stop">{row.lastErrorAt ? `${row.lastErrorAt}: ` : ""}{row.lastError}</p>}
      {state.mainError && <p className="mt-2 rounded-md bg-stop-soft px-2.5 py-1.5 text-[12.5px] text-stop">Main database: {state.mainError}</p>}
      {row && state.waiting > 0 && row.status === "ready" && <p className="mt-2 text-[12.5px] text-ink-soft">{count(state.waiting)} lines are waiting in the main database: the log database couldn&apos;t take them when they were saved. They move across every few minutes, or now.</p>}
      {state.oldCopy && (
        <div className="mt-2 rounded-md bg-brand-soft px-2.5 py-2 text-[12.5px]">
          <b className="font-semibold">Copying from the old log database</b>{state.oldCopy.host && <> on <span className="font-mono">{state.oldCopy.host}</span></>}:{" "}
          {count(state.oldCopy.copied)} copied{state.oldCopy.left != null ? `, ${count(state.oldCopy.left)} still to copy` : ""}. Lines not yet across aren&apos;t shown here.
          {state.oldCopy.unreachable && <span className="block text-stop">Can&apos;t reach the old one: {state.oldCopy.unreachable}</span>}
          <div className="mt-1.5 flex flex-wrap gap-2">
            <Button type="button" disabled={!!busy || row?.status !== "ready"} onClick={() => void copyOld()}>{busy === "copyOld" ? "Copying…" : "Copy the rest"}</Button>
            <Button type="button" variant="ghost" disabled={!!busy} onClick={() => void leaveOld()}>Leave them there</Button>
          </div>
        </div>
      )}
      {row?.status === "stopped" && (state.log?.lines ?? 0) > 0 && <p className="mt-2 text-[12.5px] text-ink-soft">{count(state.log!.lines)} lines are still in the stopped log database. They are shown either way; move them back to keep the whole log in the main database, then remove it.</p>}
      {row?.status === "ready" && state.inMain > 0 && <p className="mt-2 text-[12.5px] text-ink-soft">{count(state.inMain)} older lines are still in the main database (from before the log database, or while it was stopped). They are shown either way; copy them across to free the main database.</p>}

      {form ? addressForm : (
        <div className="mt-3 flex flex-wrap gap-2">
          {!row && <Button type="button" onClick={() => setForm(true)}>Set up a log database</Button>}
          {behind && row.status !== "provisioning" && <Button type="button" disabled={!!busy} onClick={() => void run("update", () => updateLogDatabase({ owner }), (d) => `Log database up to date (version ${d.version})`)}>{busy === "update" ? "Updating…" : "Update now"}</Button>}
          {row && state.waiting > 0 && row.status === "ready" && <Button type="button" variant="secondary" disabled={!!busy} onClick={() => void run("move", () => moveWaitingLogLines({ owner }), (d) => d.moved ? `${count(d.moved)} lines moved` : "Nothing could be moved yet")}>{busy === "move" ? "Moving…" : "Move waiting lines now"}</Button>}
          {row?.status === "ready" && state.inMain > 0 && <Button type="button" variant="secondary" disabled={!!busy} onClick={() => void copy()}>{busy === "copy" ? "Copying…" : "Copy older lines across"}</Button>}
          {row?.status === "ready" && limit != null && <Button type="button" variant="secondary" disabled={!!busy} onClick={() => void trim()}>{busy === "trim" ? "Removing…" : "Remove oldest months now"}</Button>}
          {row && <Button type="button" variant="secondary" disabled={!!busy} onClick={() => setForm(true)}>Change address</Button>}
          {row?.status === "stopped" && (state.log?.lines ?? 0) > 0 && <Button type="button" variant="secondary" disabled={!!busy} onClick={() => void moveBack()}>{busy === "moveBack" ? "Moving…" : "Move lines back to the main database"}</Button>}
          {row?.status === "stopped" && <Button type="button" disabled={!!busy} onClick={() => void run("start", () => startLogDatabase({ owner }), () => "Log database in use again")}>{busy === "start" ? "Starting…" : "Start using it again"}</Button>}
          {row && row.status !== "stopped" && row.status !== "failed" && <Button type="button" variant="ghost" disabled={!!busy} onClick={() => void stop()}>Stop using it</Button>}
          {row && (row.status === "stopped" || row.status === "failed") && <Button type="button" variant="ghost" disabled={!!busy} onClick={() => void remove()}>Remove</Button>}
        </div>
      )}
      {confirmDialog}
    </section>
  );
}
