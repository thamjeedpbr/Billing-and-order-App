import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { paymentAccountStatement } from "@/lib/services/account-statement";
import { fmtDate, fmtDateTime, num2 } from "@/lib/format";
import type { SPRec } from "@/lib/list-params";
import { AutoPrint } from "../../reports/[slug]/print";

const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

/**
 * A cash / bank account's whole statement for the period, oldest first, A4; prints itself. The account page's grid
 * loads a page at a time, so its Print opens this instead. `?from=&to=`
 */
export default async function AccountStatementPrint({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SPRec> }) {
  const session = await requirePermission("account.view");
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const from = day(sp.from), to = day(sp.to);
  const st = await paymentAccountStatement(session, Number(id), { from, to }).catch(() => null);
  if (!st) notFound();
  const b = session.business!; const sym = b.currencySymbol; const tz = b.timeZone;
  const m = (v: string | number) => `${Number(v) < 0 ? "−" : ""}${sym}${num2(Math.abs(Number(v)))}`;
  const a = st.account;
  return (
    <div className="mx-auto max-w-[820px] bg-white p-6 text-[12px] text-black print:max-w-none print:p-0">
      <style>{`@media print { @page { size: A4; margin: 12mm; } body { background: #fff; } .no-print { display: none } thead { display: table-header-group } }`}</style>
      <div className="mb-3 flex items-end justify-between border-b border-black pb-2">
        <div>
          <div className="text-[16px] font-bold">{b.name}</div>
          <div className="text-[13px] font-semibold">Account statement — {a.name}</div>
          <div className="text-[11px]">{[a.bankName, a.accountNumber && `A/C ${a.accountNumber}`, a.ifsc && `IFSC ${a.ifsc}`, a.locationName].filter(Boolean).join(" · ")}</div>
        </div>
        <div className="text-right text-[11px]">
          <div>{from ? fmtDate(from, tz) : "Start"} – {to ? fmtDate(to, tz) : "Now"}</div>
          <div>{st.rows.length} entries</div>
          <div>Printed {fmtDateTime(new Date(), tz)}</div>
        </div>
      </div>
      <div className="mb-3 grid grid-cols-4 gap-2 text-center">
        {[["Opening", st.opening], ["Money in", st.totalIn], ["Money out", st.totalOut], ["Closing", st.closing]].map(([l, v]) => (
          <div key={l} className="rounded border border-gray-300 p-1.5"><div className="text-[10.5px] text-gray-600">{l}</div><div className="text-[13px] font-semibold tabular-nums">{m(v!)}</div></div>
        ))}
      </div>
      <table className="w-full border-collapse text-[11.5px]">
        <thead><tr className="border-b border-black text-left"><th className="py-1">Date</th><th>Ref</th><th>Details</th><th className="text-right">In</th><th className="text-right">Out</th><th className="text-right">Balance</th></tr></thead>
        <tbody>
          <tr className="border-b border-gray-200"><td className="py-1">{from ? fmtDate(from, tz) : ""}</td><td /><td>Opening balance</td><td /><td /><td className="text-right tabular-nums">{m(st.opening)}</td></tr>
          {st.rows.map((r) => (
            <tr key={r.id} className="break-inside-avoid border-b border-gray-200 align-top">
              <td className="py-1 whitespace-nowrap">{fmtDate(r.at, tz)}</td>
              <td className="font-mono">{r.docNos || r.ref || `#${r.id}`}</td>
              <td>{[r.kind, r.contactName, r.method, r.detail, r.note].filter(Boolean).join(" · ")}</td>
              <td className="text-right tabular-nums">{r.inflow ? m(r.inflow) : ""}</td>
              <td className="text-right tabular-nums">{r.outflow ? m(r.outflow) : ""}</td>
              <td className="text-right tabular-nums">{m(r.balance)}</td>
            </tr>
          ))}
          {st.rows.length === 0 && <tr><td colSpan={6} className="py-3 text-center text-gray-500">No payment transactions in this period.</td></tr>}
        </tbody>
        <tfoot><tr className="border-t border-black font-semibold"><td className="py-1" colSpan={3}>Closing balance{to ? ` ${fmtDate(to, tz)}` : ""}</td><td className="text-right tabular-nums">{m(st.totalIn)}</td><td className="text-right tabular-nums">{m(st.totalOut)}</td><td className="text-right tabular-nums">{m(st.closing)}</td></tr></tfoot>
      </table>
      <AutoPrint />
    </div>
  );
}
