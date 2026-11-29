import { notFound } from "next/navigation";
import { can, ForbiddenError, requireSession } from "@/lib/auth/session";
import { getSettlement } from "@/lib/services/settlement";
import { fmtDate, num2 } from "@/lib/format";
import { REASON_LABELS } from "@/lib/hrm-labels";
import { AutoPrint } from "../../reports/[slug]/print";

/** docs/32 §9 — the final settlement on A4, with the working of each line, for the person to sign. Auto-prints. */
export default async function SettlementPrint({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!can(session, "hrm.payroll.create")) throw new ForbiddenError("hrm.payroll.create");
  const st = await getSettlement(session, Number((await params).id));
  if (!st) notFound();
  const b = session.business!; const tz = b.timeZone; const sym = b.currencySymbol;
  const minus = (k: string) => k === "deduct" || k === "advance";
  const paid = st.docs.filter((d) => d.status !== "cancelled").reduce((a, d) => a + Number(d.paid), 0);
  return (
    <div className="mx-auto max-w-[680px] bg-white p-6 text-[12.5px] text-black print:max-w-none print:p-0">
      <style>{`@media print { @page { size: A4; margin: 14mm; } body { background: #fff; } }`}</style>
      {st.status === "cancelled" && <div className="mb-3 rounded border border-red-400 px-2 py-1 text-center font-semibold text-red-700">CANCELLED</div>}
      {st.status === "draft" && <div className="mb-3 rounded border border-gray-400 px-2 py-1 text-center font-semibold text-gray-700">DRAFT — not approved yet</div>}
      <div className="mb-3 flex items-start justify-between border-b border-black pb-2">
        <div className="text-[17px] font-bold">{b.name}</div>
        <div className="text-right"><div className="text-[15px] font-bold">Final settlement</div><div className="font-mono text-[11px] text-gray-600">{st.settlementNo}</div></div>
      </div>
      <table className="mb-3 w-full text-[12px]"><tbody>
        <tr><td className="w-36 py-0.5 text-gray-600">Name</td><td className="font-semibold">{st.name}{st.designation ? ` · ${st.designation}` : ""}</td></tr>
        <tr><td className="py-0.5 text-gray-600">Joined</td><td>{st.joinedOn ? fmtDate(st.joinedOn, tz) : "—"}</td></tr>
        <tr><td className="py-0.5 text-gray-600">Last working day</td><td>{fmtDate(st.lastDay, tz)}{st.service ? ` · ${st.service} of service` : ""}</td></tr>
        <tr><td className="py-0.5 text-gray-600">Reason</td><td>{REASON_LABELS[st.reason]}</td></tr>
        <tr><td className="py-0.5 text-gray-600">Monthly wage</td><td>{sym}{num2(st.wage)} (used for leave and end of service)</td></tr>
      </tbody></table>
      <table className="w-full border-collapse">
        <thead><tr className="border-b border-black text-left"><th className="py-1">Item</th><th className="py-1 text-right">{sym}</th></tr></thead>
        <tbody>{st.lines.map((l, i) => (
          <tr key={i} className="border-b border-gray-200 align-top">
            <td className="py-1"><div className="font-medium">{l.name}</div>{l.typed ? <div className="text-[11px] text-gray-600">Agreed amount{l.calc ? ` (worked out ${num2(l.calc)})` : ""}</div> : l.note && <div className="text-[11px] text-gray-600">{l.note}</div>}</td>
            <td className="py-1 text-right tabular-nums">{minus(l.key) ? "− " : ""}{num2(l.amount)}</td>
          </tr>
        ))}</tbody>
        <tfoot><tr className="border-t-2 border-black text-[14px] font-bold"><td className="py-1.5">Total due</td><td className="py-1.5 text-right tabular-nums">{sym}{num2(st.total)}</td></tr></tfoot>
      </table>
      {st.status === "paid" && <p className="mt-3 text-[11.5px] text-gray-700">Paid in full · {sym}{num2(paid)}</p>}
      {st.status === "approved" && <p className="mt-3 text-[11.5px] text-gray-700">Paid {sym}{num2(paid)} · still to pay {sym}{num2(st.owed)}</p>}
      {st.notes && <p className="mt-2 text-[11.5px]">{st.notes}</p>}
      <p className="mt-4 text-[11.5px]">I have received the above in full and final settlement of all dues for my employment.</p>
      <div className="mt-12 grid grid-cols-2 gap-10 text-[11px]"><div className="border-t border-gray-400 pt-1">Signature of {st.name}</div><div className="border-t border-gray-400 pt-1 text-right">For {b.name}</div></div>
      <AutoPrint />
    </div>
  );
}
