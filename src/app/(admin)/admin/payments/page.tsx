import Link from "next/link";
import { Stat } from "@/components/ui";
import { AdminHeader, Box, Empty, Sub } from "@/components/admin/ui";
import { paymentTotals, recentPayments } from "@/lib/services/platform-overview";
import { inr } from "@/lib/platform/admin-format";
import { fmtDateShort } from "@/lib/format";

export const dynamic = "force-dynamic";
const METHOD: Record<string, string> = { upi: "UPI", bank: "Bank transfer", cash: "Cash", card: "Card", other: "Other" };

/** Super admin › Payments: every subscription payment recorded, newest first (docs/19 §3). */
export default async function PaymentsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;
  const [rows, t] = await Promise.all([recentPayments(500, q), paymentTotals()]);
  const shown = rows.reduce((a, r) => a + Number(r.amount), 0);
  return (
    <div className="flex flex-col gap-3.5">
      <AdminHeader title="Payments" subtitle="Every payment recorded against a business's plan. Record a new one on the business's Plan & payments tab." />
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        <Stat label="This month" value={inr(t.this_month)} tone="blue" />
        <Stat label="Last month" value={inr(t.last_month)} />
        <Stat label="This year" value={inr(t.this_year)} />
        <Stat label={q ? "Shown (filtered)" : "Shown"} value={inr(shown)} hint={`${rows.length} payment${rows.length === 1 ? "" : "s"}`} />
      </div>
      <form action="/admin/payments" className="flex gap-2">
        <input name="q" defaultValue={q ?? ""} placeholder="Search business or reference (UTR)" className="h-9 w-[300px] rounded-lg border border-line bg-white px-3 text-[13.5px] focus:border-accent focus:outline-none" />
        <button className="h-9 rounded-lg border border-line bg-white px-3 text-[13.5px] font-semibold hover:bg-zebra">Search</button>
        {q && <Link href="/admin/payments" className="self-center text-[13px] text-accent hover:underline">Clear</Link>}
      </form>
      <Box>
        {rows.length === 0 ? <Empty>{q ? "No payment matches." : "No payments recorded yet."}</Empty> : (
          <div className="max-xl:overflow-x-auto">
            <table className="dt">
              <thead><tr><th>Paid on</th><th>Business</th><th>Plan</th><th className="num">Amount</th><th>Method</th><th>Reference</th><th className="num">Periods</th><th>Paid until</th><th>Recorded by</th></tr></thead>
              <tbody>{rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap">{fmtDateShort(r.paid_at)}</td>
                  <td><Link href={`/admin/businesses/${r.business_id}?tab=plan`} className="font-semibold text-brand hover:underline">{r.business}</Link>{r.note && <Sub>{r.note}</Sub>}</td>
                  <td>{r.plan}</td>
                  <td className="num font-semibold">{inr(r.amount)}</td>
                  <td>{METHOD[r.method] ?? r.method}</td>
                  <td className="font-mono text-[12.5px]">{r.reference ?? "—"}</td>
                  <td className="num">{r.periods}</td>
                  <td className="whitespace-nowrap">{r.period_end_after ? fmtDateShort(r.period_end_after) : "—"}</td>
                  <td>{r.by ?? "—"}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Box>
    </div>
  );
}
