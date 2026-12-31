"use client";
import { Fragment, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Decimal from "decimal.js";
import { closeDay, dayAccount, startDay, verifyDay } from "@/app/(app)/reports/daily-money/actions";
import type { DayEntry, DayPage } from "@/lib/services/money-days";
import { checkDiff, checkHint, DAY_STATUS, signed as fmt, sumOf, type DayCheck, type DayLine } from "@/lib/payments/money-day";
import { TodayList } from "@/components/money/TransferMoney";
import { Alert, Badge, Button, Field, Input, LinkButton, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmtDate, fmtDateTime, fmtTime } from "@/lib/format";
import { toCsv } from "@/lib/csv";
import { useTimeZone } from "@/components/phone/CountryContext";

const OFFLINE = "Could not reach the server. Check the connection and try again.";
const BOX = "rounded-[10px] border border-line bg-white";
const HEAD = "flex flex-wrap items-center justify-between gap-2 border-b border-line-soft px-4 py-2.5";
const isAmount = (v: string) => /^\d{1,12}(\.\d{0,2})?$/.test(v);
const digits = (v: string) => v.replace(/[^0-9.]/g, "");
export const dayHref = (p: { branch?: number | "all"; date?: string; step?: string }) => `/reports/daily-money?${new URLSearchParams(Object.entries(p).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)]))}`;

export function StatusBadge({ status }: { status: "open" | "closed" | "verified" | null }) {
  return status ? <Badge tone={status === "closed" ? "amber" : status === "verified" ? "green" : "neutral"}>{DAY_STATUS[status]}</Badge> : <Badge>Not started</Badge>;
}
/** Short in red, extra in blue, else "Matches". */
export function Diff({ value, sym }: { value: string | Decimal; sym: string }) {
  const d = new Decimal(value);
  return d.isZero() ? <span className="text-ink-soft">Matches</span> : <span className={`font-semibold ${d.lt(0) ? "text-stop" : "text-accent-2"}`}>{fmt(d.abs().toFixed(2), sym)} {d.lt(0) ? "short" : "extra"}</span>;
}

/** Which branch and day: the same bar over the report and every step. */
export function DayPick({ branches, branch, day, today, all, step }: { branches: Array<{ id: number; name: string }>; branch: number | "all"; day: string; today: string; all: boolean; step?: string }) {
  const router = useRouter();
  const go = (b: number | "all", d: string) => router.push(dayHref({ branch: b, date: d === today ? undefined : d }));
  return (
    <div className="mb-3 flex flex-wrap gap-2">
      {(branches.length > 1 || all) && <div className="w-64 max-sm:w-full"><Select value={String(branch)} aria-label="Branch" onChange={(e) => go(e.target.value === "all" ? "all" : Number(e.target.value), day)}>
        {all && branches.length > 1 && <option value="all">All branches</option>}{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></div>}
      {!step && <div className="w-44 max-sm:w-full"><Input type="date" value={day} max={today} aria-label="Day" onChange={(e) => e.target.value && go(branch, e.target.value)} /></div>}
    </div>);
}

/** Daily money report of one branch (docs/mockups/daily-money-report.html). */
export function DailyMoney(p: DayPage & { step: string | null; canExport: boolean }) {
  const { state: d, sym } = p, tz = useTimeZone();
  const at = (iso: string | null, by: string) => (iso ? `${localDay(iso, tz) === p.day ? fmtTime(iso, tz) : fmtDateTime(iso, tz)}${by ? ` by ${by}` : ""}` : "");
  const here = { branch: p.branchId, date: p.day === p.today ? undefined : p.day };
  const step = p.step === "start" && p.start && !p.unclosed ? "start" : p.step === "close" && p.close ? "close" : p.step === "verify" && d?.status === "closed" && p.canVerify ? "verify" : null;
  const pick = <DayPick branches={p.branches} branch={p.branchId} day={p.day} today={p.today} all={p.everyBranch} step={step ?? undefined} />;
  if (step) return (<>{pick}<div className="max-w-[640px]">
    {step === "start" ? <StartDay key={p.branchId} {...p} /> : step === "close" ? <CloseDay key={d!.id} {...p} /> : <VerifyDay {...p} closed={at(d!.closedAt, d!.closedBy)} />}
  </div></>);

  const act = !d ? (p.start && !p.unclosed ? <LinkButton variant="primary" href={dayHref({ ...here, step: "start" })}>Start the day</LinkButton> : null)
    : d.status === "open" ? (p.close ? <LinkButton variant="primary" href={dayHref({ ...here, step: "close" })}>Close the day</LinkButton> : null)
    : d.status === "closed" ? (p.canVerify ? <LinkButton variant="primary" href={dayHref({ ...here, step: "verify" })}>Verify</LinkButton> : null)
    : p.canVerify ? <OpenAgain id={d.id} /> : null;
  return (<>
    {pick}
    <div className="grid gap-4">
      {p.unclosed && <Alert tone="info">{fmtDate(p.unclosed)} is still open for {p.branch}. <Link className="font-semibold underline" href={dayHref({ branch: p.branchId, date: p.unclosed, step: p.canCount ? "close" : undefined })}>{p.canCount ? "Close it" : "Open it"}</Link>{!d && p.day === p.today ? " before you start today." : ""}</Alert>}
      <section className={`${BOX} flex flex-wrap items-center justify-between gap-3 px-4 py-3`}>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><h2 className="text-[16px] font-semibold">{p.branch}, {fmtDate(p.day)}</h2><StatusBadge status={d?.status ?? null} /></div>
          {d && <p className="mt-0.5 text-[13px] text-ink-soft">{[`Started ${at(d.openedAt, d.openedBy)}`, d.closedAt && `Closed ${at(d.closedAt, d.closedBy)}`, d.verifiedAt && `Verified ${at(d.verifiedAt, d.verifiedBy)}`].filter(Boolean).join(". ")}</p>}
        </div>
        <div className="flex flex-wrap gap-2 max-sm:w-full max-sm:[&>*]:flex-1">{act}
          {p.view && <LinkButton href={`/print/daily-money?branch=${p.branchId}&date=${p.day}`} target="_blank" prefetch={false}>Print</LinkButton>}
          {p.view && p.canExport && <Button type="button" variant="secondary" onClick={() => saveCsv(p)}>CSV</Button>}</div>
      </section>
      {d?.after && <Alert>{d.after.count} {d.after.count === 1 ? "entry was" : "entries were"} added or removed after closing, {fmt(d.after.net, sym)} in all. The figures below include this, the daily check does not.</Alert>}
      {p.view && <Lines title={`${p.branch} accounts`} hint="Tap an account for its entries." lines={p.own} empty={`${p.branch} uses the master accounts, so it has none of its own.`} {...p} />}
      {p.view && <Lines title="Master accounts, this branch only" hint="What this branch put in or took out." lines={p.shared} master empty="Nothing went into the master accounts on this day." {...p} />}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <TodayList rows={p.transfers} sym={sym} title="Transfers, adjustments and profit sharing" empty="None on this day"
          action={p.day === p.today && (!d || d.status === "open") ? <LinkButton href={`/money/transfer?branch=${p.branchId}`}>New transfer</LinkButton> : null} />
        <section className={BOX}>
          <div className={HEAD}><h2 className="text-[15px] font-semibold">Daily check</h2></div>
          {d && d.status !== "open" ? <Checks checks={d.checks} note={d.note} sym={sym} /> : <p className="px-4 py-6 text-center text-ink-soft">Filled in when the day is closed</p>}
          {d?.openingNote && <p className="border-t border-line-soft px-4 py-2.5 text-[13.5px]"><span className="text-ink-soft">Difference at the start: </span>{d.openingNote}</p>}
        </section>
      </div>
      {p.toVerify.length > 0 && <Waiting list={p.toVerify} />}
    </div>
  </>);
}
const localDay = (iso: string, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(iso));

function Waiting({ list }: { list: DayPage["toVerify"] }) {
  return (
    <section className={BOX}><div className={HEAD}><h2 className="text-[15px] font-semibold">Waiting to be verified</h2></div>
      <div className="flex flex-wrap gap-2 px-4 py-3">{list.slice(0, 12).map((w) => <LinkButton key={`${w.branchId}:${w.day}`} href={dayHref({ branch: w.branchId, date: w.day, step: "verify" })}>{w.branch}, {fmtDate(w.day)}</LinkButton>)}
        {list.length > 12 && <span className="self-center text-[13px] text-ink-soft">and {list.length - 12} more</span>}</div></section>);
}

type Col = { key: string; label: string; of: (l: DayLine) => string | null };
function columns(lines: DayLine[], master: boolean): Col[] {
  const has = (k: "share" | "diff") => lines.some((l) => !new Decimal(l.sums[k]).isZero());
  const paid = (v: string) => new Decimal(v).neg().toFixed(2);
  return [
    ...(master ? [] : [{ key: "opening", label: "Opening", of: (l: DayLine) => l.opening }]),
    { key: "in", label: "Received", of: (l) => l.sums.in }, { key: "out", label: "Paid out", of: (l) => paid(l.sums.out) },
    ...(has("share") ? [{ key: "share", label: "Profit shared", of: (l: DayLine) => paid(l.sums.share) }] : []),
    { key: "move", label: "Moved", of: (l) => l.sums.move },
    ...(has("diff") ? [{ key: "diff", label: "Adjusted", of: (l: DayLine) => l.sums.diff }] : []),
    { key: "end", label: master ? "From this branch" : "Closing", of: (l) => l.end },
  ];
}
const cell = (v: string | null, sym: string) => (v == null || new Decimal(v).isZero() ? <span className="text-ink-soft">–</span> : fmt(v, sym));

/** Accounts as a table (cards on phones); `plain` = the printed page, nothing to tap. */
export function Lines({ title, hint, lines, empty, master = false, sym, branchId, day, plain }: { title: string; hint?: string; lines: DayLine[]; empty: string; master?: boolean; sym: string; branchId: number; day: string; plain?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const cols = columns(lines, master), last = cols[cols.length - 1]!, mid = cols.slice(0, -1);
  const id = (l: DayLine) => String(l.id ?? "none");
  const name = (l: DayLine) => (plain ? l.name : <button type="button" aria-expanded={open === id(l)} onClick={() => setOpen(open === id(l) ? null : id(l))} className="text-left font-medium text-accent hover:underline max-sm:min-h-11">{l.name}</button>);
  const book = (l: DayLine) => <Entries key={id(l)} branchId={branchId} accountId={l.id} day={day} sym={sym} />;
  return (
    <section className={BOX}>
      <div className={HEAD}><div><h2 className="text-[15px] font-semibold">{title}</h2>{hint && lines.length > 0 && !plain && <p className="text-[12.5px] text-ink-soft">{hint}</p>}</div></div>
      {lines.length === 0 ? <p className="px-4 py-5 text-center text-ink-soft">{empty}</p> : (<>
        <div className={plain ? "" : "overflow-x-auto max-sm:hidden"}><table className="dt w-full"><thead><tr><th>Account</th>{cols.map((c) => <th key={c.key} className="num">{c.label}</th>)}</tr></thead>
          <tbody>
            {lines.map((l) => <Fragment key={id(l)}><tr><td>{name(l)}</td>{mid.map((c) => <td key={c.key} className="num">{cell(c.of(l), sym)}</td>)}<td className="num font-semibold">{fmt(last.of(l) ?? "0", sym)}</td></tr>
              {open === id(l) && <tr><td colSpan={cols.length + 1} className="!whitespace-normal !bg-zebra !p-0">{book(l)}</td></tr>}</Fragment>)}
            <tr className="font-semibold"><td>Total</td>{cols.map((c) => <td key={c.key} className="num">{c === last ? fmt(sumOf(lines, c.of), sym) : cell(sumOf(lines, c.of), sym)}</td>)}</tr>
          </tbody></table></div>
        {!plain && <div className="sm:hidden">
          {lines.map((l) => <div key={id(l)} className="border-b border-line-soft px-4 py-2">
            <div className="flex items-center justify-between gap-3">{name(l)}<b className="shrink-0 font-semibold tabular-nums">{fmt(last.of(l) ?? "0", sym)}</b></div>
            {mid.filter((c) => !new Decimal(c.of(l) ?? 0).isZero()).map((c) => <div key={c.key} className="flex justify-between py-0.5 text-[13.5px]"><span className="text-ink-soft">{c.label}</span><span className="tabular-nums">{fmt(c.of(l)!, sym)}</span></div>)}
            {open === id(l) && <div className="-mx-4 mt-1 bg-zebra">{book(l)}</div>}
          </div>)}
          <div className="flex justify-between px-4 py-2.5 font-semibold"><span>Total</span><span className="tabular-nums">{fmt(sumOf(lines, last.of), sym)}</span></div>
        </div>}
      </>)}
    </section>);
}

function Entries({ branchId, accountId, day, sym }: { branchId: number; accountId: number | null; day: string; sym: string }) {
  const tz = useTimeZone();
  const [got, setGot] = useState<{ rows: DayEntry[]; more: boolean } | string | null>(null);
  useEffect(() => { let on = true; dayAccount({ branchId, accountId, day }).then((r) => on && setGot(r.ok ? r.data : r.error.message), () => on && setGot(OFFLINE)); return () => { on = false; }; }, [branchId, accountId, day]);
  if (got == null) return <p className="px-4 py-3 text-ink-soft">Loading…</p>;
  if (typeof got === "string") return <div className="px-4 py-3"><Alert>{got}</Alert></div>;
  if (!got.rows.length) return <p className="px-4 py-3 text-ink-soft">No entries on this day</p>;
  return (<div className="px-4 py-1.5 text-[13.5px]">
    {got.rows.map((r) => <div key={r.id} className="grid grid-cols-[4.5rem_minmax(0,1fr)_auto] gap-x-3 border-b border-line-soft py-1.5 last:border-b-0 sm:grid-cols-[4.5rem_minmax(0,1fr)_8rem_8rem]">
      <span className="text-ink-soft">{fmtTime(r.at, tz)}</span><span className="break-words">{r.what}</span><span className="text-right tabular-nums">{fmt(r.amount, sym)}</span>
      <span className="text-right tabular-nums text-ink-soft max-sm:hidden">{r.balance == null ? "" : fmt(r.balance, sym)}</span></div>)}
    {got.more && <p className="py-2 text-ink-soft">The first 1,000 entries are shown. Open the account for the rest.</p>}
  </div>);
}

/** The count, as it was when the day was closed. */
export function Checks({ checks, note, sym }: { checks: DayCheck[]; note: string | null; sym: string }) {
  if (!checks.length) return <p className="px-4 py-5 text-center text-ink-soft">No money to check on this day</p>;
  return (<>
    <table className="dt w-full"><thead><tr><th>Method</th><th className="num">App says</th><th className="num">Checked</th><th className="num">Result</th></tr></thead>
      <tbody>{checks.map((c, i) => <tr key={i}><td>{c.name}</td><td className="num">{fmt(c.expected, sym)}</td><td className="num">{fmt(c.counted, sym)}</td><td className="num"><Diff value={checkDiff(c)} sym={sym} /></td></tr>)}</tbody></table>
    {note && <p className="border-t border-line-soft px-4 py-2.5 text-[13.5px]"><span className="text-ink-soft">Reason: </span>{note}</p>}
  </>);
}

/** A step's save: the button, its error, and back to the report. */
function useStep(p: DayPage) {
  const router = useRouter(); const [error, setError] = useState<string | null>(null); const [pending, start] = useTransition();
  const back = dayHref({ branch: p.branchId, date: p.day === p.today ? undefined : p.day });
  const run = (go: () => Promise<{ ok: true } | { ok: false; error: { message: string; fieldErrors?: Record<string, string[]> } }>, done: string) => { setError(null); start(async () => {
    try { const r = await go(); if (!r.ok) { setError(Object.values(r.error.fieldErrors ?? {}).flat()[0] ?? r.error.message); router.refresh(); return; } toast(done); router.push(back); router.refresh(); } catch { setError(OFFLINE); }
  }); };
  return { error, pending, run, back };
}

function StartDay(p: DayPage) {
  const s = p.start!, tz = useTimeZone(), { error, pending, run, back } = useStep(p);
  const [cash, setCash] = useState(""), [note, setNote] = useState("");
  const ready = !s.drawer || isAmount(cash), diff = s.expected != null && isAmount(cash) ? new Decimal(cash).minus(s.expected) : null;
  const bad = !!diff && !diff.isZero(), missing = bad && note.trim().length < 3;
  const since = s.expected != null && s.counted != null && !new Decimal(s.expected).eq(s.counted);
  return (
    <form className={BOX} data-hotkey-form onSubmit={(e) => { e.preventDefault(); if (ready && !missing && !pending) run(() => startDay({ locationId: p.branchId, counted: s.drawer ? cash : null, seen: s.expected, note: bad ? note : null }), `${p.branch} started`); }}>
      <div className={HEAD}><h2 className="text-[16px] font-semibold">{p.branch}, {fmtDate(p.day)}</h2></div>
      <div className="grid gap-3 p-4">
        {!s.drawer ? <p>{p.branch} takes no cash, so there is nothing to count.</p> : (<>
          {s.counted != null ? <div className="flex items-baseline justify-between gap-3"><span>Cash counted at the last closing<span className="block text-[12.5px] text-ink-soft">{s.lastAt && fmtDateTime(s.lastAt, tz)}</span></span><b className="text-[18px] font-semibold tabular-nums">{fmt(s.counted, p.sym)}</b></div>
            : <p className="text-ink-soft">This is the first count here, so it is where the drawer starts.{s.account ? ` If the balance of ${s.account} is different, correct it with an Adjustment in Transfer money.` : ""}</p>}
          {since && <div className="flex items-baseline justify-between gap-3"><span>With the cash entered since then</span><b className="font-semibold tabular-nums">{fmt(s.expected!, p.sym)}</b></div>}
          <Field label={`Cash in the drawer now (${p.sym})`}><Input value={cash} onChange={(e) => setCash(digits(e.target.value))} inputMode="decimal" autoComplete="off" autoFocus placeholder="0.00" /></Field>
          {diff ? <div><Diff value={diff} sym={p.sym} /></div> : s.expected != null && <p className="text-[13px] text-ink-soft">Enter the cash you counted.</p>}
          {bad && <Field label="Reason for the difference"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>}
        </>)}
        {error && <Alert>{error}</Alert>}
      </div>
      <Foot back={back}><Button type="submit" hotkey="Ctrl+S" disabled={pending || !ready || missing}>{pending ? "Saving…" : "Start day"}</Button></Foot>
    </form>);
}
const Foot = ({ back, note, wide, children }: { back: string; note?: string; /** the note on its own line */ wide?: boolean; children: React.ReactNode }) => (
  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line-soft px-4 py-3">{note && <span className={`mr-auto text-[13px] text-ink-soft ${wide ? "w-full" : "max-sm:w-full"}`}>{note}</span>}<LinkButton href={back} data-hotkey="cancel" className="max-sm:flex-1">Cancel</LinkButton><span className="contents max-sm:[&>*]:flex-1">{children}</span></div>);

const NOTES = [500, 200, 100, 50, 20, 10, 5, 2, 1];
function CloseDay(p: DayPage) {
  const { expect, tills } = p.close!, d = p.state!, { error, pending, run, back } = useStep(p);
  const [got, setGot] = useState<Record<string, string>>({}), [note, setNote] = useState(""), [byNotes, setByNotes] = useState(false), [den, setDen] = useState<Record<string, string>>({});
  const checks = expect.map((c) => ({ ...c, counted: got[c.name] ?? "" }));
  const left = checks.filter((c) => !isAmount(c.counted)).length, bad = checks.some((c) => isAmount(c.counted) && !checkDiff(c).isZero()), missing = bad && note.trim().length < 3;
  const setNoteCount = (n: number, v: string) => { const next: Record<string, string> = { ...den, [n]: v.replace(/\D/g, "").slice(0, 6) }; setDen(next); const cash = expect.find((c) => c.cash); if (cash) setGot({ ...got, [cash.name]: String(NOTES.reduce((a, x) => a + x * Number(next[x] || 0), 0)) }); };
  return (
    <form className={BOX} data-hotkey-form onSubmit={(e) => { e.preventDefault(); if (left || missing || pending || tills.length) return;
      run(() => closeDay({ id: d.id, note: bad ? note : null, denominations: byNotes ? Object.fromEntries(Object.entries(den).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)])) : null, counts: checks.map((c) => ({ name: c.name, expected: c.expected, counted: c.counted })) }), `${p.branch} closed. Waiting for a manager to verify.`); }}>
      <div className={HEAD}><div><h2 className="text-[16px] font-semibold">{p.branch}, {fmtDate(p.day)}</h2><p className="text-[12.5px] text-ink-soft">{tills.length ? "" : "All cashier registers are closed."}</p></div></div>
      {tills.length > 0 && <div className="px-4 pt-3"><Alert>Close the cash register of {tills.join(", ")} first.</Alert></div>}
      {checks.length === 0 && <p className="px-4 py-5 text-center text-ink-soft">No money came in on this day, so there is nothing to count.</p>}
      {checks.map((c) => <div key={c.name} className="border-b border-line-soft px-4 py-3">
        <div className="grid grid-cols-2 items-center gap-x-3 gap-y-2 sm:grid-cols-[minmax(0,1fr)_8rem_9rem_8rem]">
          <div className="max-sm:col-span-2"><b className="font-semibold">{c.name}</b><span className="block text-[12.5px] text-ink-soft">{p.day === p.today ? checkHint(c.kind, c.cash) : checkHint(c.kind, c.cash).replace("Today's", "That day's")}</span>
            {c.cash && <button type="button" aria-expanded={byNotes} onClick={() => setByNotes(!byNotes)} className="text-[13px] font-medium text-accent hover:underline max-sm:min-h-11">Count by notes</button>}</div>
          <div className="tabular-nums sm:text-right"><span className="block text-[12px] text-ink-soft">App says</span>{fmt(c.expected, p.sym)}</div>
          <label><span className="block text-[12px] text-ink-soft">You see</span><Input value={c.counted} onChange={(e) => setGot({ ...got, [c.name]: digits(e.target.value) })} inputMode="decimal" autoComplete="off" placeholder="0.00" className="text-right tabular-nums" aria-label={`${c.name}: ${checkHint(c.kind, c.cash)}`} /></label>
          <div className="max-sm:col-span-2 sm:text-right">{isAmount(c.counted) ? <Diff value={checkDiff(c)} sym={p.sym} /> : <span className="text-ink-soft">–</span>}</div>
        </div>
        {c.cash && byNotes && <div className="mt-2 grid grid-cols-3 gap-2">{NOTES.map((n) => <label key={n} className="text-[13px] text-ink-soft">{p.sym}{n} ×<Input value={den[n] ?? ""} onChange={(e) => setNoteCount(n, e.target.value)} inputMode="numeric" autoComplete="off" placeholder="0" /></label>)}</div>}
      </div>)}
      {(bad || error) && <div className="grid gap-3 px-4 py-3">{bad && <Field label="Reason for the difference"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>}{error && <Alert>{error}</Alert>}</div>}
      <Foot back={back} note={tills.length ? undefined : left ? `${left} left to check` : missing ? "Write the reason to close the day" : undefined}><Button type="submit" hotkey="Ctrl+S" disabled={pending || !!left || missing || tills.length > 0}>{pending ? "Saving…" : "Close day"}</Button></Foot>
    </form>);
}

function VerifyDay(p: DayPage & { closed: string }) {
  const d = p.state!, { error, pending, run, back } = useStep(p), bad = d.checks.filter((c) => !checkDiff(c).isZero()).length;
  return (
    <div className="grid gap-4"><section className={BOX}>
      <div className={HEAD}><div><h2 className="text-[16px] font-semibold">{p.branch}, {fmtDate(p.day)}</h2><p className="text-[12.5px] text-ink-soft">Closed {p.closed}</p></div>{bad ? <Badge tone="red">{bad} difference{bad > 1 ? "s" : ""}</Badge> : <Badge tone="green">Everything matches</Badge>}</div>
      <Checks checks={d.checks} note={d.note} sym={p.sym} />
      {(d.after || error) && <div className="grid gap-3 border-t border-line-soft px-4 py-3">{d.after && <Alert>{d.after.count} {d.after.count === 1 ? "entry was" : "entries were"} added or removed after this count, {fmt(d.after.net, p.sym)} in all.</Alert>}{error && <Alert>{error}</Alert>}</div>}
      <Foot back={back} wide note="After this, changing the day needs a manager to open it again.">
        <Button type="button" variant="secondary" disabled={pending} onClick={() => run(() => verifyDay({ id: d.id, step: "send_back" }), "Sent back to staff to count again")}>Send back</Button>
        <Button type="button" disabled={pending} onClick={() => run(() => verifyDay({ id: d.id, step: "verify" }), `${p.branch} verified`)}>{pending ? "Saving…" : "Mark verified"}</Button></Foot>
    </section>{p.toVerify.length > 0 && <Waiting list={p.toVerify} />}</div>);
}

function OpenAgain({ id }: { id: number }) {
  const router = useRouter(); const [pending, start] = useTransition();
  return <Button type="button" variant="secondary" disabled={pending} onClick={() => { if (!window.confirm("Open this day again? Its money can be changed until it is verified once more.")) return;
    start(async () => { try { const r = await verifyDay({ id, step: "open_again" }); toast(r.ok ? "Open again. Verify it when you are done." : r.error.message); router.refresh(); } catch { toast(OFFLINE); } }); }}>{pending ? "Opening…" : "Open again"}</Button>;
}

function saveCsv(p: DayPage) {
  const block = (title: string, lines: DayLine[], master: boolean) => { const cols = columns(lines, master); return lines.length ? [[title], ["Account", ...cols.map((c) => c.label)], ...lines.map((l) => [l.name, ...cols.map((c) => c.of(l) ?? "")]), ["Total", ...cols.map((c) => sumOf(lines, c.of))], []] : []; };
  const rows: unknown[][] = [["Daily money report", p.branch, p.day, p.state ? DAY_STATUS[p.state.status] : "Not started"], [], ...block(`${p.branch} accounts`, p.own, false), ...block("Master accounts, this branch only", p.shared, true),
    ...(p.transfers.length ? [["Transfers, adjustments and profit sharing"], ["No.", "What", "Amount"], ...p.transfers.filter((t) => t.state !== "cancelled").map((t) => [t.docNo, t.line, `${t.sign === "-" ? "-" : ""}${t.amount}`]), []] : []),
    ...(p.state && p.state.status !== "open" ? [["Daily check"], ["Method", "App says", "Checked", "Difference"], ...p.state.checks.map((c) => [c.name, c.expected, c.counted, checkDiff(c).toFixed(2)]), ...(p.state.note ? [["Reason", p.state.note]] : [])] : [])];
  const url = URL.createObjectURL(new Blob(["\uFEFF", toCsv(rows.map((r) => r.map((v) => (typeof v === "string" && /^[=+@]/.test(v) ? `'${v}` : v))))], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a"); a.href = url; a.download = `daily-money-${p.branch.replace(/[^\p{L}\p{N}]+/gu, "-")}-${p.day}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
