"use client";
import { useMessages } from "@/components/messages/MessageTemplates";
import { plainSigns } from "@/lib/currency-signs";
import { Fragment, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createPayrollRun, updatePayrollLine, removePayrollLine, refreshPayrollRun, approvePayrollRun, payPayrollRun, cancelPayrollRun } from "@/lib/services/payroll-actions";
import { Alert, Badge, Button, Field, Input, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { periodFor } from "@/lib/payroll-calc";
import { num2 } from "@/lib/format";
import { BASIS_LABELS, CYCLE_LABELS } from "@/lib/hrm-labels";
import { BankFileButton } from "./BankFile";
import type { HrBankSettings, BankFileFormat } from "@/lib/db/schema";
import type { AttendanceSummary, PayBasis, PayCycle, PayPart, PayrollStatus } from "@/lib/db/schema";

type Err = { message: string; fieldErrors?: Record<string, string[]> } | null;

/** docs/32 §7.3 step 1 — New payroll run: cycle, period (worked out from the cycle), pay date, location. */
export function NewRunButton({ today, locations }: { today: string; locations: Array<{ id: number; name: string }> }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button onClick={() => setOpen(true)} hotkey="F2" data-hotkey="new">New payroll run</Button>
    {open && <NewRunModal today={today} locations={locations} onClose={() => setOpen(false)} />}
  </>;
}

const lastMonth = (today: string) => { const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCDate(0); return d.toISOString().slice(0, 10); };

function NewRunModal({ today, locations, onClose }: { today: string; locations: Array<{ id: number; name: string }>; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<Err>(null);
  const [cycle, setCycle] = useState<PayCycle>("monthly");
  // late in the month → this month; early → the month just ended
  const seed = (c: PayCycle) => periodFor(c, c === "monthly" && Number(today.slice(8)) < 20 ? lastMonth(today) : today);
  const [p, setP] = useState(seed("monthly"));
  const fe = (k: string) => err?.fieldErrors?.[k];
  const pick = (c: PayCycle) => { setCycle(c); setP(seed(c)); };
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    start(async () => {
      const r = await createPayrollRun({ cycle, periodFrom: p.from, periodTo: p.to, payDate: g("payDate"), locationId: g("locationId"), notes: g("notes") } as never);
      if (r.ok) { toast("Worked out — check it, then approve"); router.push(`/staff/payroll/${r.data.id}`); } else setErr(r.error);
    });
  }
  return (
    <Modal title="New payroll run" onClose={onClose} width="w-[520px]">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <Field label="Paid every">
          <div className="flex flex-wrap gap-1">{(["weekly", "fortnightly", "monthly", "yearly"] as const).map((c) => (
            <button type="button" key={c} onClick={() => pick(c)} className={`rounded-md border px-3 py-1.5 text-[13px] font-medium ${cycle === c ? "border-brand bg-brand text-white" : "border-line bg-white text-ink-soft hover:bg-sel"}`}>{CYCLE_LABELS[c]}</button>
          ))}</div>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          {cycle === "monthly"
            ? <Field label="Month"><Input type="month" value={p.from.slice(0, 7)} onChange={(e) => e.target.value && setP(periodFor("monthly", `${e.target.value}-01`))} autoFocus /></Field>
            : <Field label="Any day in the period"><Input type="date" value={p.from} onChange={(e) => e.target.value && setP(periodFor(cycle, e.target.value))} /></Field>}
          <Field label="Pay date" required error={fe("payDate")}><Input type="date" name="payDate" defaultValue={today} /></Field>
          <Field label="From" error={fe("periodFrom")}><Input type="date" value={p.from} onChange={(e) => setP({ ...p, from: e.target.value })} /></Field>
          <Field label="To" error={fe("periodTo")}><Input type="date" value={p.to} onChange={(e) => setP({ ...p, to: e.target.value })} /></Field>
        </div>
        {locations.length > 1 && <Field label="Location" error={fe("locationId")} hint="Only people who work there"><Select name="locationId" defaultValue=""><option value="">All locations</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>}
        <Field label="Notes"><Textarea name="notes" rows={2} /></Field>
        <p className="text-[12px] text-ink-soft">Everyone whose pay is “{CYCLE_LABELS[cycle].toLowerCase()}” is added and worked out. Joiners and leavers are paid for their days only.</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Working out…" : "Work it out"}</Button></div>
      </form>
    </Modal>
  );
}

/** "24 worked · 1 absent · 2 leave (1 unpaid) · 3 h overtime" */
const attWords = (a: AttendanceSummary) => [
  `${a.worked + a.offWorked} worked${a.offWorked ? ` (${a.offWorked} on days off)` : ""}`, a.absent && `${a.absent} absent`, a.half && `${a.half} half`,
  a.paidLeave + a.unpaidLeave && `${a.paidLeave + a.unpaidLeave} leave${a.unpaidLeave ? ` (${a.unpaidLeave} unpaid)` : ""}`, a.overtime && `${a.overtime} h overtime`,
].filter(Boolean).join(" · ");

export type RunLine = {
  id: number; userId: number; name: string; code: string | null; mobile: string | null; basis: PayBasis; rate: string; units: string; unpaidDays: string; overtimeHours: string;
  gross: string; deductions: string; advanceRecovery: string; net: string; breakdown: PayPart[]; docNo: string | null; paid: boolean; due: string | null; notes: string | null;
  /** deduction rules: taken from salary (in deductions) and the business share on top */
  statutory: string; employer: string;
  /** H3: typed on the run (wins over attendance), and what attendance said */
  typed: boolean; attendance: AttendanceSummary | null;
};
export type PayMethods = { methods: Array<{ id: number; name: string; kind: string; defaultAccountId: number | null }>; accounts: Array<{ id: number; name: string }> };

const typed = (b: PayBasis) => b === "daily" || b === "hourly";
const clean = (v: string) => String(Number(v));

/** docs/32 §7.3 — a run's grid. Draft: days / hours, unpaid days, overtime and advance typed per row; approved: pay per row or all. */
export function RunGrid({ runId, status, lines, totals, sym, canEdit, canApprove, canPay, pay, payDate, runNo, period, bank, rules = [] }: {
  runId: number; status: PayrollStatus; lines: RunLine[]; totals: { gross: string; deductions: string; statutory: string; employer: string; advance: string; net: string; owed: string }; sym: string;
  /** deduction rules on this run: one column each (their short name) */
  rules?: Array<{ id: number; label: string }>;
  canEdit: boolean; canApprove: boolean; canPay: boolean; pay: PayMethods | null; payDate: string; runNo: string; period: string;
  /** H4: the Bank file box (approved / paid runs, hrm.payroll.pay) */
  bank?: { settings: HrBankSettings & { format: BankFileFormat }; paperTypes: Array<{ id: number; name: string }> } | null;
}) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm(), { fill } = useMessages();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState<number | null>(null);
  const [payFor, setPayFor] = useState<number[] | "all" | null>(null);
  const draft = status === "draft";
  const edit = draft && canEdit;
  const byRule = (l: RunLine, id: number) => l.breakdown.filter((p) => p.type === "statutory" && p.ref === `rule:${id}`).reduce((a, p) => a - Number(p.amount), 0);
  const other = (l: RunLine) => Number(l.deductions) - Number(l.statutory);
  const hasRules = rules.length > 0;
  const hasEmployer = Number(totals.employer) > 0;
  const ruleTotal = (id: number) => lines.reduce((a, l) => a + byRule(l, id), 0);
  const dash = (v: number) => (Math.abs(v) > 0.004 ? num2(v) : "—");

  const save = (l: RunLine, k: "units" | "unpaidDays" | "overtimeHours" | "advanceRecovery", v: string) => {
    if (clean(v || "0") === clean(l[k])) return;
    const next = { ...l, [k]: v || "0" };
    start(async () => {
      const r = await updatePayrollLine({ lineId: l.id, units: typed(l.basis) ? next.units : null, unpaidDays: next.unpaidDays, overtimeHours: next.overtimeHours, advance: next.advanceRecovery, notes: l.notes } as never);
      if (r.ok) router.refresh(); else toast(r.error.message, "error");
    });
  };
  const backToAtt = (l: RunLine) => start(async () => {
    const r = await updatePayrollLine({ lineId: l.id, units: null, unpaidDays: 0, overtimeHours: 0, advance: l.advanceRecovery, notes: l.notes, useAttendance: true } as never);
    if (r.ok) { toast(`${l.name}: days and overtime from attendance again`); router.refresh(); } else toast(r.error.message, "error");
  });
  const cell = (l: RunLine, k: "units" | "unpaidDays" | "overtimeHours" | "advanceRecovery", show = true) => !show ? <span className="text-ink-soft">—</span> : edit
    ? <input key={`${l.id}-${k}-${l[k]}`} type="number" step="any" min={0} defaultValue={clean(l[k])} onBlur={(e) => save(l, k, e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        className="h-7 w-[72px] rounded-md border border-line bg-white px-2 text-right text-[13px] tabular-nums focus:border-accent focus:outline-none focus:ring-2 focus:ring-sel" aria-label={`${k} for ${l.name}`} />
    : <span className="tabular-nums">{num2(l[k])}</span>;

  const removeLine = async (l: RunLine) => {
    if (!(await ask({ title: `Take ${l.name} off this run?`, message: "They can be paid for this period in another run, or added back with Work out again.", confirmLabel: "Take off", danger: true }))) return;
    start(async () => {
      const r = await removePayrollLine({ lineId: l.id });
      if (r.ok) router.refresh(); else toast(r.error.message, "error");
    });
  };
  const refresh = () => start(async () => {
    const r = await refreshPayrollRun({ runId });
    if (r.ok) { toast(`Worked out again${r.data.added ? ` · ${r.data.added} added` : ""}${r.data.removed ? ` · ${r.data.removed} no longer due` : ""}`); router.refresh(); } else toast(r.error.message, "error");
  });
  const approve = async () => {
    const posted = num2(Number(totals.gross) - Number(totals.deductions));
    if (!(await ask({ title: `Approve ${runNo}?`, message: `Posts ${sym}${posted} of salary expense for ${period}, one for each person, and sets off ${sym}${num2(totals.advance)} from advances. To change it after, cancel the run.`, confirmLabel: "Approve — post the salaries", danger: false }))) return;
    start(async () => {
      const r = await approvePayrollRun({ runId });
      if (r.ok) { toast(`Posted ${r.data.posted} ${r.data.posted === 1 ? "salary" : "salaries"}`); router.refresh(); } else toast(r.error.message, "error");
    });
  };
  const cancel = async () => {
    if (!(await ask({ title: `Cancel ${runNo}?`, message: draft ? "The draft is dropped; the period can be run again." : "Its salary expenses are cancelled. Money already paid stays on each person's staff account as an advance. The period can be run again.", confirmLabel: "Cancel run", danger: true }))) return;
    start(async () => {
      const r = await cancelPayrollRun({ runId });
      if (r.ok) { toast("Run cancelled"); router.refresh(); } else toast(r.error.message, "error");
    });
  };
  const toPay = lines.filter((l) => l.docNo && !l.paid && Number(l.due) > 0.005);
  const payTotal = (ids: number[] | "all") => (ids === "all" ? toPay : toPay.filter((l) => ids.includes(l.id))).reduce((a, l) => a + Number(l.due), 0);

  return (
    <div className="gbox !p-0">
      <div className="overflow-x-auto"><table className="dt">
        <thead><tr>
          <th>Staff member</th><th>Pay</th>
          {draft ? <><th className="text-right">Days / hours</th><th className="text-right">Unpaid days</th><th className="text-right">Overtime h</th></> : null}
          <th className="text-right">Gross</th>
          {hasRules ? <>{rules.map((r) => <th key={r.id} className="text-right">{r.label}</th>)}<th className="text-right">Other</th></> : <th className="text-right">Deductions</th>}
          <th className="text-right">Advance</th><th className="text-right">Net</th>
          {hasEmployer && <><th className="text-right">Business pays</th><th className="text-right">Total cost</th></>}
          {!draft && <><th>Expense</th><th /></>}<th />
        </tr></thead>
        <tbody>{lines.map((l) => (
          <Fragment key={l.id}>
            <tr>
              <td><button className="text-left font-medium text-ink hover:text-brand" onClick={() => setOpen(open === l.id ? null : l.id)}>{open === l.id ? "▾" : "▸"} {l.name}</button>{l.code && <div className="pl-3 text-[11.5px] text-ink-soft">{l.code}</div>}</td>
              <td className="whitespace-nowrap tabular-nums">{num2(l.rate)} {BASIS_LABELS[l.basis]}
                {draft && l.attendance && (l.typed
                  ? edit && <button type="button" className="ml-1.5 rounded px-1 text-[11px] font-semibold text-accent hover:bg-sel" title="Put back the days and overtime from Attendance" onClick={() => backToAtt(l)}>↺ attendance</button>
                  : <span className="ml-1.5 rounded-full bg-brand-soft px-1.5 py-px text-[10.5px] font-semibold text-brand-2" title={attWords(l.attendance)}>from attendance</span>)}</td>
              {draft && <>
                <td className="text-right">{typed(l.basis) ? cell(l, "units") : <span className="text-ink-soft">{clean(l.units)} days</span>}</td>
                <td className="text-right">{cell(l, "unpaidDays", !typed(l.basis))}</td>
                <td className="text-right">{cell(l, "overtimeHours")}</td>
              </>}
              <td className="text-right tabular-nums">{num2(l.gross)}</td>
              {hasRules ? <>{rules.map((r) => <td key={r.id} className="text-right tabular-nums">{dash(byRule(l, r.id))}</td>)}<td className="text-right tabular-nums">{dash(other(l))}</td></>
                : <td className="text-right tabular-nums">{Number(l.deductions) ? num2(l.deductions) : "—"}</td>}
              <td className="text-right">{draft ? cell(l, "advanceRecovery") : <span className="tabular-nums">{Number(l.advanceRecovery) ? num2(l.advanceRecovery) : "—"}</span>}</td>
              <td className="text-right font-semibold tabular-nums">{num2(l.net)}</td>
              {hasEmployer && <><td className="text-right tabular-nums">{dash(Number(l.employer))}</td><td className="text-right tabular-nums">{num2(Number(l.gross) + Number(l.employer))}</td></>}
              {!draft && <>
                <td className="font-mono text-[12.5px]">{l.docNo ?? "—"}</td>
                <td>{status === "cancelled" ? null : l.paid || !l.docNo ? <Badge tone="blue">paid</Badge> : <Badge tone="amber">to pay {num2(l.due)}</Badge>}</td>
              </>}
              <td className="whitespace-nowrap text-right">
                {edit && <button className="rounded px-2 py-1 text-[12px] font-semibold text-accent-2 hover:bg-sel" onClick={() => removeLine(l)}>Remove</button>}
                {!draft && status !== "cancelled" && <>
                  {canPay && pay && !l.paid && l.docNo && <button className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" onClick={() => setPayFor([l.id])}>Pay</button>}
                  <a className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" href={`/print/payslip/${l.id}`} target="_blank" rel="noreferrer">Payslip</a>
                  {l.mobile && <a className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" target="_blank" rel="noreferrer"
                    href={`https://wa.me/${l.mobile.replace(/\D/g, "")}?text=${encodeURIComponent(plainSigns(fill("staff.payslip", { staff: l.name, period, run_no: runNo, gross: `${sym}${num2(l.gross)}`, deductions_line: `\nDeductions: ${sym}${num2(l.deductions)}`, advance_line: `\nAdvance set off: ${sym}${num2(l.advanceRecovery)}`, net: `${sym}${num2(l.net)}` })))}`}>WhatsApp</a>}
                </>}
              </td>
            </tr>
            {open === l.id && (
              <tr className="bg-sel/50"><td colSpan={(draft ? 10 : 9) + (hasRules ? rules.length : 0) + (hasEmployer ? 2 : 0)} className="px-6 py-2 text-[12.5px] text-ink-soft">
                {l.breakdown.filter((p) => p.type !== "advance" && p.type !== "employer").map((p, i) => <span key={i} className="mr-3 whitespace-nowrap">{p.name}{p.note ? ` (${p.note})` : ""} <b className="tabular-nums text-ink">{Number(p.amount) < 0 ? "− " : ""}{num2(Math.abs(Number(p.amount)))}</b></span>)}
                {l.breakdown.some((p) => p.type === "employer") && <span className="mr-3 whitespace-nowrap">Business pays on top: {l.breakdown.filter((p) => p.type === "employer").map((p) => `${p.name} ${num2(p.amount)}`).join(" · ")}</span>}
                {l.attendance && <span className="mr-3 whitespace-nowrap">Attendance: {attWords(l.attendance)}{l.typed ? " (typed figures used)" : ""}</span>}
                {Number(l.advanceRecovery) > 0 && <span className="mr-3 whitespace-nowrap">Advance set off <b className="tabular-nums text-ink">− {num2(l.advanceRecovery)}</b></span>}
                <Link href={`/staff/${l.userId}`} className="font-semibold text-accent hover:underline">Pay &amp; benefits →</Link>
              </td></tr>
            )}
          </Fragment>
        ))}</tbody>
        <tfoot><tr className="bg-well font-semibold">
          <td colSpan={draft ? 5 : 2} className="!pl-3">{lines.length} {lines.length === 1 ? "person" : "people"}</td>
          <td className="text-right tabular-nums">{num2(totals.gross)}</td>
          {hasRules ? <>{rules.map((r) => <td key={r.id} className="text-right tabular-nums">{num2(ruleTotal(r.id))}</td>)}<td className="text-right tabular-nums">{num2(Number(totals.deductions) - Number(totals.statutory))}</td></> : <td className="text-right tabular-nums">{num2(totals.deductions)}</td>}
          <td className="text-right tabular-nums">{num2(totals.advance)}</td><td className="text-right tabular-nums">{num2(totals.net)}</td>
          {hasEmployer && <><td className="text-right tabular-nums">{num2(totals.employer)}</td><td className="text-right tabular-nums">{num2(Number(totals.gross) + Number(totals.employer))}</td></>}
          {!draft && <td colSpan={2} />}<td />
        </tr></tfoot>
      </table></div>
      {status !== "cancelled" && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2">
          {draft
            ? <span className="text-[13px] text-ink-soft">Posts <b className="text-ink">{sym}{num2(Number(totals.gross) - Number(totals.deductions) + Number(totals.statutory))}</b> of salary expense{hasEmployer && <> + <b className="text-ink">{sym}{num2(totals.employer)}</b> business share</>}{Number(totals.statutory) + Number(totals.employer) > 0 && <> · <b className="text-ink">{sym}{num2(Number(totals.statutory) + Number(totals.employer))}</b> owed to the government</>} · <b className="text-ink">{sym}{num2(totals.advance)}</b> set off from advances</span>
            : <span className="text-[13px] text-ink-soft">{Number(totals.owed) > 0.005 ? <>Still to pay <b className="text-ink">{sym}{num2(totals.owed)}</b> to {toPay.length} {toPay.length === 1 ? "person" : "people"}</> : "Everyone is paid"}</span>}
          <span className="ml-auto flex gap-2 max-sm:grid max-sm:w-full max-sm:grid-cols-2 max-sm:[&>:last-child:nth-child(odd)]:col-span-2">
            {(draft ? canEdit : canApprove) && <Button variant="secondary" onClick={cancel} disabled={pending}>Cancel run</Button>}
            {edit && <Button variant="secondary" onClick={refresh} disabled={pending}>Work out again</Button>}
            {draft && canApprove && <Button onClick={approve} disabled={pending || !lines.length}>Approve — post the salaries</Button>}
            {(status === "approved" || status === "paid") && bank && <BankFileButton runId={runId} runNo={runNo} sym={sym} settings={bank.settings} paperTypes={bank.paperTypes} />}
            {status === "approved" && canPay && pay && toPay.length > 0 && <Button onClick={() => setPayFor("all")} disabled={pending}>Pay all</Button>}
          </span>
        </div>
      )}
      {confirmDialog}
      {payFor && pay && <PayModal runId={runId} lineIds={payFor === "all" ? null : payFor} total={payTotal(payFor)} people={payFor === "all" ? toPay.length : payFor.length} sym={sym} pay={pay} payDate={payDate}
        onClose={() => setPayFor(null)} onPaid={() => { setPayFor(null); router.refresh(); }} />}
    </div>
  );
}

function PayModal({ runId, lineIds, total, people, sym, pay, payDate, onClose, onPaid }: {
  runId: number; lineIds: number[] | null; total: number; people: number; sym: string; pay: PayMethods; payDate: string; onClose: () => void; onPaid: () => void;
}) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<Err>(null);
  const methods = pay.methods.filter((m) => m.kind !== "credit");
  const [method, setMethod] = useState<number | "">(methods.find((m) => m.defaultAccountId)?.id ?? methods[0]?.id ?? "");
  const fe = (k: string) => err?.fieldErrors?.[k];
  const sum = `${sym}${num2(total)}`;
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    start(async () => {
      const r = await payPayrollRun({ runId, lineIds, paymentMethodId: method, accountId: g("accountId"), paidOn: g("paidOn"), referenceNo: g("referenceNo") } as never);
      if (r.ok) { toast(`Paid ${r.data.paid} ${r.data.paid === 1 ? "person" : "people"}`); onPaid(); } else setErr(r.error);
    });
  }
  return (
    <Modal title={`Pay ${people} ${people === 1 ? "person" : "people"} — ${sum}`} onClose={onClose} width="w-[480px]">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Paid by" required error={fe("paymentMethodId")}><Select value={method} onChange={(e) => setMethod(Number(e.target.value))} autoFocus>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
          <Field label="From account" hint="Blank = the method's own"><Select name="accountId" defaultValue=""><option value="">—</option>{pay.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
          <Field label="Paid on" required error={fe("paidOn")}><Input type="date" name="paidOn" defaultValue={payDate} /></Field>
          <Field label="Reference"><Input name="referenceNo" placeholder="optional" /></Field>
        </div>
        <p className="text-[12px] text-ink-soft">One payment for each person, on their staff account. Cash from the drawer goes on the open register.</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={pending || !method}>{pending ? "Paying…" : `Pay ${sum}`}</Button></div>
      </form>
    </Modal>
  );
}
