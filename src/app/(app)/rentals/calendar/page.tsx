import type { ReactNode } from "react";
import Link from "next/link";
import { can, requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { calendarMonthTx, fleetProductsTx } from "@/lib/services/rental-desk";
import { prefillHref } from "@/lib/rental-prefill";
import { MonthCalendar, type MonthDay } from "@/components/rentals/MonthCalendar";
import { FilterSheet } from "@/components/ui/phone";
import { productColour } from "@/components/rentals/colours";
import { EmptyState, LinkButton, PageHeader, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { str } from "@/lib/list-params";
import { calendar, deliveryTrips, rentalOptions } from "@/lib/services/rental-queries";
import { fmtDateTime } from "@/lib/format";
import { atLocalDate, localDay } from "@/lib/dates";

/**
 * Rental calendar (modules/rental.md §Features 4). Two views:
 * - Month (default): bookings as bars coloured by item, a product filter and legend, day / booking drawers.
 * - Units: units / bulk items as rows, 14 days as columns; booked cells shaded (bulk: qty used / total), the overdue part
 *   red; an empty cell starts a new rental for that unit and day.
 * URL params: view (month | units) · month (YYYY-MM) · product · from · loc.
 */
const DAYS = 14;
export default async function RentalCalendarPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("rental.calendar");
  const sp = await searchParams;
  const tz = session.business!.timeZone;
  const o = await rentalOptions(session);
  // only a fleet of my own shops (the list is already scoped; the URL is not)
  const loc = o.fleets.find((f) => f.id === Number(str(sp, "loc")))?.id ?? o.fleets[0]?.id;
  const fromDay = /^\d{4}-\d{2}-\d{2}$/.test(str(sp, "from")) ? str(sp, "from") : localDay(new Date(), tz);
  const start = atLocalDate(`${fromDay}T00:00`, tz); // midnight on the shop's clock
  const shift = (days: number) => localDay(new Date(start.getTime() + days * 86400000 + 12 * 3600000), tz);
  const link = (f: string) => `/rentals/calendar?view=units&from=${f}${loc ? `&loc=${loc}` : ""}`;
  if (!loc) return <div><PageHeader title="Rental calendar" /><EmptyState title="No rental fleet yet" hint="Choose a fleet location in Settings › Rental." /></div>;
  const view = str(sp, "view") === "units" ? "units" : "month";
  const views = <span className="flex gap-1"><LinkButton href={`/rentals/calendar?loc=${loc}`} variant={view === "month" ? "primary" : "secondary"}>Month</LinkButton><LinkButton href={`/rentals/calendar?view=units&loc=${loc}`} variant={view === "units" ? "primary" : "secondary"}>Units</LinkButton></span>;
  if (view === "month") return <MonthView session={session} sp={sp} loc={loc} fleets={o.fleets} views={views} />;
  const [rows, trips] = await Promise.all([calendar(session, { locationId: loc, from: start, days: DAYS }), deliveryTrips(session, { locationId: loc, from: start, days: DAYS })]);
  const days = Array.from({ length: DAYS }, (_, i) => new Date(start.getTime() + i * 86400000 + 12 * 3600000));
  const canCreate = can(session, "rental.create");
  const dayFmt = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "2-digit", month: "short", timeZone: tz });
  return (
    <div>
      <PageHeader title="Rental calendar" subtitle="What is booked or out over the next two weeks. Red = overdue, not back yet. Amber = maintenance hold. D / P = delivery / return pickup that day." actions={<LinkButton href="/rentals">Rentals</LinkButton>} />
      <Toolbar>
        {views}
        <LinkButton href={link(shift(-7))}>← Week</LinkButton>
        <LinkButton href={link(localDay(new Date(), tz))} variant="ghost">Today</LinkButton>
        <LinkButton href={link(shift(7))}>Week →</LinkButton>
        <LinkButton href="/rentals/availability" variant="ghost">Availability</LinkButton>
        {o.fleets.length > 1 && <span className="ml-auto flex gap-1">{o.fleets.map((f) => <LinkButton key={f.id} href={`/rentals/calendar?view=units&from=${fromDay}&loc=${f.id}`} variant={f.id === loc ? "primary" : "secondary"}>{f.name}</LinkButton>)}</span>}
      </Toolbar>
      {rows.length === 0 ? <EmptyState title="No rentable items at this fleet" hint="Set items up in Rental items & rates and move their stock to the fleet." /> : (
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt dt-plain">
            <thead><tr><th className="sticky left-0 z-[1] min-w-48 max-sm:min-w-32 bg-white">Item</th>{days.map((d, i) => <th key={i} className="min-w-16 text-center text-[11px]">{dayFmt.format(d)}</th>)}</tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.key}>
                <td className="sticky left-0 z-[1] bg-white"><div className="font-medium">{r.label}</div><div className="font-mono text-[11px] text-ink-soft">{r.sub}</div></td>
                {r.cells.map((c, i) => {
                  const tone = c.overdue ? "bg-red-200 text-red-900" : c.hold && !c.booked ? "bg-amber-100 text-amber-900" : c.booked > 0 ? (r.bulkTotal != null && c.booked < r.bulkTotal ? "bg-blue-100" : "bg-blue-300 text-white") : "";
                  return (
                    <td key={i} className={`p-0 text-center text-[11px] ${tone}`} title={c.rentals.map((x) => x.rentNo).join(", ")}>
                      {c.rentals[0] ? <Link href={`/rentals/${c.rentals[0].id}`} className="block px-1 py-2">{r.bulkTotal != null ? `${c.booked}/${r.bulkTotal}` : c.rentals[0].rentNo.slice(-4)}{(c.delivery || c.pickup) && <sup className="ml-0.5 font-semibold" title={[c.delivery && "Delivery", c.pickup && "Return pickup"].filter(Boolean).join(" + ")}>{c.delivery ? "D" : ""}{c.pickup ? "P" : ""}</sup>}</Link> : (!c.hold && r.bookable && canCreate ? <Link href={prefillHref({ start: `${localDay(days[i]!, tz)}T09:00`, end: `${localDay(new Date(days[i]!.getTime() + 86400000), tz)}T09:00`, locationId: loc, items: [{ productId: r.productId, qty: 1, serialId: r.serialId }] })} className="block py-2 text-transparent hover:bg-brand-soft hover:text-brand" title="New rental from this day">+</Link> : <span className="block py-2" title={c.hold ? "Maintenance hold" : undefined}>{c.hold ? "hold" : "\u00a0"}</span>)}
                    </td>
                  );
                })}
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {trips.length > 0 && <div className="mt-3 rounded-md border border-line bg-white shadow-[var(--shadow)]">
        <div className="flex h-9 items-center border-b border-line-soft px-3 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Deliveries & pickups</div>
        <table className="dt"><thead><tr><th>When</th><th>Trip</th><th>Rental</th><th>Customer</th><th>Address</th></tr></thead>
          <tbody>{trips.map((x) => (
            <tr key={`${x.kind}${x.id}`}><td className="tabular-nums">{fmtDateTime(x.at, tz)}</td><td>{x.kind === "delivery" ? "Delivery" : "Return pickup"}</td>
              <td><Link href={`/rentals/${x.id}`} className="text-brand hover:underline">{x.rentNo}</Link></td><td>{x.customer}</td><td className="whitespace-pre-wrap text-[12px]">{x.address ?? "—"}</td></tr>
          ))}</tbody></table>
      </div>}
    </div>
  );
}

/** Month view: the month's days (Monday first, whole weeks) on the shop's clock and the bookings touching them. */
async function MonthView({ session, sp, loc, fleets, views }: { session: Awaited<ReturnType<typeof requirePermission>>; sp: Awaited<SP>; loc: number; fleets: Array<{ id: number; name: string }>; views: ReactNode }) {
  const tz = session.business!.timeZone;
  const today = localDay(new Date(), tz);
  const month = /^\d{4}-\d{2}$/.test(str(sp, "month")) ? str(sp, "month") : today.slice(0, 7);
  const productId = Number(str(sp, "product")) || null;
  const first = `${month}-01`;
  const utc = (d: string) => new Date(`${d}T00:00:00Z`);
  const add = (d: string, n: number) => { const x = utc(d); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const gridStart = add(first, -((utc(first).getUTCDay() + 6) % 7));
  const nextMonth = add(`${month}-28`, 4).slice(0, 7), prevMonth = add(first, -1).slice(0, 7);
  const weeks = Math.ceil(((utc(add(`${nextMonth}-01`, -1)).getTime() - utc(gridStart).getTime()) / 86400000 + 1) / 7);
  const days: MonthDay[] = Array.from({ length: weeks * 7 }, (_, i) => { const d = add(gridStart, i); return { day: d, from: atLocalDate(`${d}T00:00`, tz).getTime(), to: atLocalDate(`${add(d, 1)}T00:00`, tz).getTime(), inMonth: d.startsWith(month), today: d === today }; });
  const db = await getDb();
  const [bars, products] = await Promise.all([calendarMonthTx(db, session, { locationId: loc, from: new Date(days[0]!.from), to: new Date(days[days.length - 1]!.to), productId }), fleetProductsTx(db, session.business!.id)]);
  const shown = [...new Map(bars.map((b) => [b.productId, b.product])).entries()];
  const href = (p: Record<string, string | number | null>) => { const q = new URLSearchParams({ loc: String(loc), month, ...(productId ? { product: String(productId) } : {}) }); for (const [k, v] of Object.entries(p)) { if (v == null || v === "") q.delete(k); else q.set(k, String(v)); } return `/rentals/calendar?${q}`; };
  const title = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(utc(first));
  return (
    <div>
      <PageHeader title="Rental calendar" subtitle="Bookings by month, coloured by item. Click a day for its pickups and returns, or a booking to open it." actions={<LinkButton href="/rentals">Rentals</LinkButton>} />
      {/* phones: view · month · filter in two short rows (docs/24 §4) */}
      <div className="mb-3 flex flex-col gap-2 sm:hidden">
        <FilterSheet bar={productId ? products.find((p) => p.id === productId)?.name ?? "One item" : "Month · All items"} items={[
          { k: "links", label: "View", value: "month", options: [{ value: "month", label: "Month", href: href({}) }, { value: "units", label: "Units, two weeks", href: `/rentals/calendar?view=units&loc=${loc}` }] },
          { k: "field", label: "Item", node: <select name="product" defaultValue={productId ?? ""} aria-label="Item"><option value="">All items</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select> },
          ...(fleets.length > 1 ? [{ k: "links" as const, label: "Fleet", value: String(loc), options: fleets.map((f) => ({ value: String(f.id), label: f.name, href: `/rentals/calendar?loc=${f.id}&month=${month}` })) }] : []),
        ]} />
        <div className="flex items-center justify-between rounded-xl border border-line bg-white p-1">
          <LinkButton href={href({ month: prevMonth })} variant="ghost" aria-label="Previous month">←</LinkButton>
          <span className="text-[16px] font-semibold">{title}</span>
          <LinkButton href={href({ month: nextMonth })} variant="ghost" aria-label="Next month">→</LinkButton>
        </div>
      </div>
      <div className="max-sm:hidden"><Toolbar>
        {views}
        <LinkButton href={href({ month: prevMonth })}>←</LinkButton>
        <span className="min-w-32 text-center text-[13.5px] font-semibold">{title}</span>
        <LinkButton href={href({ month: nextMonth })}>→</LinkButton>
        <LinkButton href={href({ month: today.slice(0, 7) })} variant="ghost">This month</LinkButton>
        <form className="flex items-center gap-1" action="/rentals/calendar"><input type="hidden" name="loc" value={loc} /><input type="hidden" name="month" value={month} />
          <select name="product" defaultValue={productId ?? ""} className="h-[30px] rounded-md border border-line px-2 text-[13px]" aria-label="Item"><option value="">All items</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          <button type="submit" className="h-[30px] rounded-md border border-line px-2 text-[12.5px] hover:border-accent">Show</button></form>
        {fleets.length > 1 && <span className="ml-auto flex gap-1">{fleets.map((f) => <LinkButton key={f.id} href={`/rentals/calendar?loc=${f.id}&month=${month}`} variant={f.id === loc ? "primary" : "secondary"}>{f.name}</LinkButton>)}</span>}
      </Toolbar></div>
      <MonthCalendar days={days} bars={bars} locationId={loc} canCreate={can(session, "rental.create")} />
      {shown.length > 0 && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] max-sm:hidden">{shown.map(([id, name]) => (
        <a key={id} href={href({ product: productId === id ? null : id })} className="inline-flex items-center gap-1 hover:underline"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: productColour(id) }} />{name}</a>))}
        <span className="text-ink-soft">· red ring = overdue · faded = back</span></div>}
    </div>
  );
}
