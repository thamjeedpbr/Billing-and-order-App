import { notFound } from "next/navigation";
import { can, ForbiddenError, requireSession } from "@/lib/auth/session";
import { commissionStatement } from "@/lib/services/commissions";
import { COMMISSION_BASIS_LABEL, COMMISSION_MODULE_LABEL, type CommissionBasis, type CommissionModule } from "@/lib/commission-rules";
import { fmtDate, fmtDateTime, num2 } from "@/lib/format";
import { AutoPrint } from "../../print/reports/[slug]/print";
import type { SPRec } from "@/lib/list-params";

const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

/** Commission statement per earner per period (modules/commissions.md §Screens): A4, auto-prints. `?user=&from=&to=` */
export default async function CommissionStatementPrint({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requireSession();
  if (!can(session, "commissions.view_own") && !can(session, "commissions.view_all")) throw new ForbiddenError("commissions.view_own");
  const sp = await searchParams;
  const tz = session.business!.timeZone;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz ?? "Asia/Kolkata" }).format(new Date());
  const from = day(sp.from) ?? `${today.slice(0, 7)}-01`, to = day(sp.to) ?? today;
  const st = await commissionStatement(session, { userId: Number(sp.user) || session.user.id, from, to });
  if (!st) notFound();
  const b = session.business!; const sym = b.currencySymbol;
  const m = (v: string | number) => `${Number(v) < 0 ? "−" : ""}${sym}${num2(Math.abs(Number(v)))}`;
  const raw = [
    ...st.entries.map((e) => ({ date: e.entryDate, kind: "entry" as const, text: `${e.docNo ?? `#${e.sourceId}`} · ${COMMISSION_MODULE_LABEL[e.module as CommissionModule] ?? e.module} · ${COMMISSION_BASIS_LABEL[e.basis as CommissionBasis] ?? e.basis} ${e.rateType === "fixed" ? `${sym}${num2(e.rate)}` : `${Number(e.rate)}%`} on ${sym}${num2(e.baseAmount)}${e.note ? ` — ${e.note}` : ""}`, amount: Number(e.amount) })),
    ...st.payouts.map((p) => ({ date: p.paid_on, kind: "payout" as const, text: `Paid out${p.doc_no ? ` (expense ${p.doc_no})` : ""}${p.note ? ` — ${p.note}` : ""}${p.cancelled ? " — cancelled" : ""}`, amount: p.cancelled ? 0 : -Number(p.amount) })),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.kind === "entry" ? -1 : 1));
  const lines = raw.reduce<Array<(typeof raw)[number] & { balance: number }>>((acc, l) => [...acc, { ...l, balance: (acc.at(-1)?.balance ?? Number(st.opening)) + l.amount }], []);
  return (
    <div className="mx-auto max-w-[820px] bg-white p-6 text-[12px] text-black print:max-w-none print:p-0">
      <style>{`@media print { @page { size: A4; margin: 12mm; } body { background: #fff; } .no-print { display: none } }`}</style>
      <div className="mb-3 flex items-end justify-between border-b border-black pb-2">
        <div><div className="text-[16px] font-bold">{b.name}</div><div className="text-[13px] font-semibold">Commission statement</div></div>
        <div className="text-right text-[11px]"><div className="text-[13px] font-semibold">{st.user.name}</div><div>{fmtDate(from)} – {fmtDate(to)}</div><div>Printed {fmtDateTime(new Date(), tz)}</div></div>
      </div>
      <div className="mb-3 grid grid-cols-5 gap-2 text-center">
        {[["Brought forward", st.opening], ["Earned", st.earned], ["Reversed", `-${st.reversed}`], ["Paid out", `-${st.paid}`], ["Balance due", st.closing]].map(([l, v]) => (
          <div key={l} className="rounded border border-gray-300 p-1.5"><div className="text-[10.5px] text-gray-600">{l}</div><div className="text-[13px] font-semibold tabular-nums">{m(v!)}</div></div>
        ))}
      </div>
      <table className="w-full border-collapse text-[11.5px]">
        <thead><tr className="border-b border-black text-left"><th className="py-1">Date</th><th>Details</th><th className="text-right">Amount</th><th className="text-right">Balance</th></tr></thead>
        <tbody>
          <tr className="border-b border-gray-200"><td className="py-1">{fmtDate(from)}</td><td>Balance brought forward</td><td /><td className="text-right tabular-nums">{m(st.opening)}</td></tr>
          {lines.map((l, i) => (
            <tr key={i} className="border-b border-gray-200 align-top"><td className="py-1 whitespace-nowrap">{fmtDate(l.date)}</td><td>{l.text}</td><td className="text-right tabular-nums">{m(l.amount)}</td><td className="text-right tabular-nums">{m(l.balance)}</td></tr>
          ))}
          {lines.length === 0 && <tr><td colSpan={4} className="py-3 text-center text-gray-500">Nothing earned or paid in this period.</td></tr>}
        </tbody>
        <tfoot><tr className="border-t border-black font-semibold"><td className="py-1" colSpan={3}>Balance due {fmtDate(to)}</td><td className="text-right tabular-nums">{m(st.closing)}</td></tr></tfoot>
      </table>
      <div className="mt-10 grid grid-cols-2 gap-10 text-[11px]"><div className="border-t border-gray-400 pt-1">Received by</div><div className="border-t border-gray-400 pt-1 text-right">For {b.name}</div></div>
      <AutoPrint />
    </div>
  );
}
