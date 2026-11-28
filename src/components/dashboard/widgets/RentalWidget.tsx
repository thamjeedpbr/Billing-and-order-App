import Link from "next/link";
import type { Session } from "@/lib/auth/session";
import { Card } from "@/components/ui";
import { money, fmtDateTime } from "@/lib/format";
import { rentalWidgetData } from "@/lib/services/rental-reports";
import { RentalDayToggle } from "@/components/rentals/RentalDayToggle";

/**
 * Dashboard widget "Rentals" (modules/rental.md §Dashboard widgets): out now, going out / due back today, overdue,
 * deposits held, and the oldest overdue rentals. An async server component like the others in widgets.tsx — the page
 * wraps it in its own <Suspense>. Show it when the rental module is on and the user has dashboard.widget.rental (or a
 * rental view key).
 */
export async function RentalWidget({ session }: { session: Session }) {
  const d = await rentalWidgetData(session);
  const sym = session.business!.currencySymbol;
  const tile = (label: string, value: string | number, href: string, tone = "") => (
    <Link href={href} className="rounded-md border border-line-soft px-3 py-2 hover:bg-zebra">
      <div className="text-[11.5px] text-ink-soft">{label}</div>
      <div className={`text-[20px] font-semibold tabular-nums leading-tight ${tone}`}>{value}</div>
    </Link>
  );
  return (
    <Card>
      <div className="gbox-title flex items-center justify-between gap-2"><span>Rentals</span><Link href="/rentals" className="text-[13px] font-semibold normal-case tracking-normal text-accent hover:underline">Open rentals</Link></div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tile("Out now", `${d.outRentals}${d.outUnits ? ` · ${d.outUnits} items` : ""}`, "/rentals?tab=out")}
        {tile("Going out / due today", `${d.goingToday} / ${d.dueToday}`, "/rentals?tab=today")}
        {tile("Overdue", d.overdue, "/rentals?tab=overdue", d.overdue ? "text-red-700" : "")}
        {tile("Deposits held", money(d.depositsHeld, sym), "/reports/rentals?view=deposits")}
      </div>
      <RentalDayToggle days={d.days} />
      {d.overdueList.length > 0 && (
        <ul className="mt-2 divide-y divide-line-soft text-[13px]">{d.overdueList.map((r) => (
          <li key={r.id} className="flex justify-between gap-2 py-1"><Link href={`/rentals/${r.id}`} className="text-brand hover:underline">{r.rentNo}</Link><span className="flex-1 truncate text-ink-soft">{r.customer}</span><span className="tabular-nums text-red-700">due {fmtDateTime(r.endAt)}</span></li>
        ))}</ul>
      )}
    </Card>
  );
}
