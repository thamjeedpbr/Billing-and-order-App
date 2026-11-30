import { Fragment } from "react";
import { notFound } from "next/navigation";
import { can, ForbiddenError, requireSession } from "@/lib/auth/session";
import { getPayslip } from "@/lib/services/payroll";
import { fmtDate, num2 } from "@/lib/format";
import { AutoPrint } from "../../reports/[slug]/print";

/** docs/32 §7.4 — one payslip (A5-ish on A4): earnings, deductions, advance set off, net, what was paid. Auto-prints. */
export default async function PayslipPrint({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const others = can(session, "hrm.pay_details") || can(session, "hrm.payroll.create");
  if (!others && !can(session, "hrm.self")) throw new ForbiddenError("hrm.pay_details");
  const p = await getPayslip(session, Number((await params).id));
  if (!p) notFound();
  // My HR (hrm.self): their own payslip only
  if (!others && p.line.userId !== session.user.id) throw new ForbiddenError("hrm.pay_details");
  const b = session.business!; const tz = b.timeZone; const sym = b.currencySymbol;
  const { line, run, person } = p;
  const month = run.cycle === "monthly" && run.periodFrom.endsWith("-01") ? new Date(`${run.periodFrom}T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }) : null;
  const earn = line.breakdown.filter((x) => ["basic", "allowance", "overtime", "earning", "ctc"].includes(x.type));
  const less = line.breakdown.filter((x) => x.type === "deduction" || x.type === "unpaid_leave" || x.type === "statutory");
  // deduction rules: what the business pays on top (not taken from their pay)
  const ontop = line.breakdown.filter((x) => x.type === "employer");
  const adv = Number(line.advanceRecovery);
  const row = (name: string, amount: string | number, minus = false) => (
    <tr className="border-b border-gray-200"><td className="py-1">{name}</td><td className="py-1 text-right tabular-nums">{minus ? "− " : ""}{num2(Math.abs(Number(amount)))}</td></tr>
  );
  return (
    <div className="mx-auto max-w-[620px] bg-white p-6 text-[12.5px] text-black print:max-w-none print:p-0">
      <style>{`@media print { @page { size: A4; margin: 14mm; } body { background: #fff; } .no-print { display: none } }`}</style>
      {p.cancelled && <div className="mb-3 rounded border border-red-400 px-2 py-1 text-center font-semibold text-red-700">CANCELLED — this run was cancelled</div>}
      <div className="mb-3 flex items-start justify-between border-b border-black pb-2">
        <div><div className="text-[17px] font-bold">{b.name}</div></div>
        <div className="text-right"><div className="text-[15px] font-bold">Payslip</div><div>{month ?? `${fmtDate(run.periodFrom, tz)} – ${fmtDate(run.periodTo, tz)}`}</div><div className="font-mono text-[11px] text-gray-600">{run.runNo}</div></div>
      </div>
      <table className="mb-3 w-full text-[12px]"><tbody>
        <tr><td className="w-32 py-0.5 text-gray-600">Name</td><td className="font-semibold">{person.name}{person.code ? ` · ${person.code}` : ""}</td></tr>
        {person.designation && <tr><td className="py-0.5 text-gray-600">Designation</td><td>{person.designation}</td></tr>}
        <tr><td className="py-0.5 text-gray-600">Period</td><td>{fmtDate(run.periodFrom, tz)} – {fmtDate(run.periodTo, tz)} · pay date {fmtDate(run.payDate, tz)}</td></tr>
        {person.bank && <tr><td className="py-0.5 text-gray-600">Bank</td><td>{person.bank}</td></tr>}
      </tbody></table>
      <table className="w-full border-collapse">
        <thead><tr className="border-b border-black text-left"><th className="py-1">Earnings</th><th className="py-1 text-right">{sym}</th></tr></thead>
        <tbody>{earn.map((x, i) => <Fragment key={i}>{row(x.note ? `${x.name} (${x.note})` : x.name, x.amount, Number(x.amount) < 0)}</Fragment>)}</tbody>
        <tbody><tr className="font-semibold"><td className="py-1">Gross pay</td><td className="py-1 text-right tabular-nums">{num2(Number(line.gross) - less.filter((x) => x.type === "unpaid_leave").reduce((a, x) => a + Number(x.amount), 0))}</td></tr></tbody>
        {(less.length > 0 || adv > 0) && <>
          <thead><tr className="border-b border-black text-left"><th className="pt-3 pb-1">Deductions</th><th /></tr></thead>
          <tbody>{less.map((x, i) => <Fragment key={i}>{row(x.type === "statutory" && x.note ? `${x.name} (${x.note})` : x.name, x.amount, true)}</Fragment>)}{adv > 0 && row("Advance set off", adv, true)}</tbody>
        </>}
        <tfoot><tr className="border-t-2 border-black text-[14px] font-bold"><td className="py-1.5">Net pay</td><td className="py-1.5 text-right tabular-nums">{sym}{num2(line.net)}</td></tr></tfoot>
      </table>
      {ontop.length > 0 && (
        <table className="mt-4 w-full border-collapse text-[12px]">
          <thead><tr className="border-b border-gray-400 text-left"><th className="py-1 font-semibold">Paid by the business on top <span className="font-normal text-gray-600">(not taken from your pay)</span></th><th /></tr></thead>
          <tbody>{ontop.map((x, i) => <Fragment key={i}>{row(x.note ? `${x.name} (${x.note})` : x.name, x.amount)}</Fragment>)}</tbody>
        </table>
      )}
      <p className="mt-3 text-[11.5px] text-gray-700">Paid {sym}{num2(p.paidOut)}{Number(p.balance) > 0 ? ` · still to pay ${sym}${num2(p.balance)}` : ""}</p>
      <div className="mt-12 grid grid-cols-2 gap-10 text-[11px]"><div className="border-t border-gray-400 pt-1">Received by</div><div className="border-t border-gray-400 pt-1 text-right">For {b.name}</div></div>
      <AutoPrint />
    </div>
  );
}
