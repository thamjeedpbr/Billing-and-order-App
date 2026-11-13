import Link from "next/link";
import { requirePermission } from "@/lib/auth/session";
import { EmptyState, LinkButton, PageHeader, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { str } from "@/lib/list-params";
import { calendar, rentalOptions } from "@/lib/services/rental-queries";
import { atLocalDate, localDay } from "@/lib/dates";

/**
 * Rental calendar, kept simple (modules/rental.md §Features 4): units / bulk items as rows, 14 days as columns.
 * Booked cells are shaded (bulk: qty used / total), the overdue part of a booking is red. URL params: from · loc.
 */
const DAYS = 14;
export default async function RentalCalendarPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("rental.calendar");
  const sp = await searchParams;
  const tz = session.business!.timeZone;
  const o = await rentalOptions(session);
  const loc = Number(str(sp, "loc")) || o.fleets[0]?.id;
  const fromDay = /^\d{4}-\d{2}-\d{2}$/.test(str(sp, "from")) ? str(sp, "from") : localDay(new Date(), tz);
  const start = atLocalDate(`${fromDay}T00:00`, tz); // midnight on the shop's clock
  const shift = (days: number) => localDay(new Date(start.getTime() + days * 86400000 + 12 * 3600000), tz);
  const link = (f: string) => `/rentals/calendar?from=${f}${loc ? `&loc=${loc}` : ""}`;
  if (!loc) return <div><PageHeader title="Rental calendar" /><EmptyState title="No rental fleet yet" hint="Choose a fleet location in Settings › Rental." /></div>;
  const rows = await calendar(session, { locationId: loc, from: start, days: DAYS });
  const days = Array.from({ length: DAYS }, (_, i) => new Date(start.getTime() + i * 86400000 + 12 * 3600000));
  const dayFmt = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "2-digit", month: "short", timeZone: tz });
  return (
    <div>
      <PageHeader title="Rental calendar" subtitle="What is booked or out over the next two weeks. Red = overdue, not back yet. Amber = maintenance hold." actions={<LinkButton href="/rentals">Rentals</LinkButton>} />
      <Toolbar>
        <LinkButton href={link(shift(-7))}>← Week</LinkButton>
        <LinkButton href={link(localDay(new Date(), tz))} variant="ghost">Today</LinkButton>
        <LinkButton href={link(shift(7))}>Week →</LinkButton>
        {o.fleets.length > 1 && <span className="ml-auto flex gap-1">{o.fleets.map((f) => <LinkButton key={f.id} href={`/rentals/calendar?from=${fromDay}&loc=${f.id}`} variant={f.id === loc ? "primary" : "secondary"}>{f.name}</LinkButton>)}</span>}
      </Toolbar>
      {rows.length === 0 ? <EmptyState title="No rentable items at this fleet" hint="Set items up in Rental items & rates and move their stock to the fleet." /> : (
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th className="sticky left-0 z-[1] min-w-48 bg-white">Item</th>{days.map((d, i) => <th key={i} className="min-w-16 text-center text-[11px]">{dayFmt.format(d)}</th>)}</tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.key}>
                <td className="sticky left-0 z-[1] bg-white"><div className="font-medium">{r.label}</div><div className="font-mono text-[11px] text-ink-soft">{r.sub}</div></td>
                {r.cells.map((c, i) => {
                  const tone = c.overdue ? "bg-red-200 text-red-900" : c.hold && !c.booked ? "bg-amber-100 text-amber-900" : c.booked > 0 ? (r.bulkTotal != null && c.booked < r.bulkTotal ? "bg-blue-100" : "bg-blue-300 text-white") : "";
                  return (
                    <td key={i} className={`p-0 text-center text-[11px] ${tone}`} title={c.rentals.map((x) => x.rentNo).join(", ")}>
                      {c.rentals[0] ? <Link href={`/rentals/${c.rentals[0].id}`} className="block px-1 py-2">{r.bulkTotal != null ? `${c.booked}/${r.bulkTotal}` : c.rentals[0].rentNo.slice(-4)}</Link> : <span className="block py-2" title={c.hold ? "Maintenance hold" : undefined}>{c.hold ? "hold" : "\u00a0"}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
