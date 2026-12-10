import { can, requirePermission } from "@/lib/auth/session";
import { Button, EmptyState, Input, LinkButton, PageHeader, Stat, Toolbar } from "@/components/ui";
import { getDb } from "@/lib/db/client";
import { windowPricesTx } from "@/lib/services/rental-desk";
import { AvailabilityDesk } from "@/components/rentals/AvailabilityDesk";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { str } from "@/lib/list-params";
import { rentalOptions } from "@/lib/services/rental-queries";
import { atLocalDate } from "@/lib/dates";

/** "2026-11-13T09:30" on the shop's clock (what a datetime-local input holds). */
function localInput(d: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
const RX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const addDays = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/**
 * Availability (modules/rental.md §Availability screen): pick a time range, see every rental item with total / booked /
 * on hold / free, the tier rates and the price of the window; Book / the cart open New rental prefilled (lib/rental-prefill).
 * URL params: from · to · loc (shop clock) · q (name, SKU or barcode).
 */
export default async function RentalAvailabilityPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("rental.calendar");
  const sp = await searchParams;
  const tz = session.business!.timeZone;
  const o = await rentalOptions(session);
  // only a fleet of my own shops (the list is already scoped; the URL is not)
  const loc = o.fleets.find((f) => f.id === Number(str(sp, "loc")))?.id ?? o.fleets[0]?.id;
  const now = new Date(); now.setSeconds(0, 0);
  const fromIn = RX.test(str(sp, "from")) ? str(sp, "from") : localInput(now, tz);
  const toIn = RX.test(str(sp, "to")) ? str(sp, "to") : localInput(new Date(now.getTime() + 86400000), tz);
  const start = atLocalDate(fromIn, tz), end = atLocalDate(toIn, tz);
  const q = str(sp, "q");
  const today = localInput(now, tz).slice(0, 10);
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  const sat = addDays(today, (6 - dow + 7) % 7);
  const presets = [
    { label: "Today", from: localInput(now, tz), to: `${localInput(now, tz) < `${today}T20:00` ? today : addDays(today, 1)}T20:00` }, { label: "Tomorrow", from: `${addDays(today, 1)}T09:00`, to: `${addDays(today, 1)}T20:00` },
    { label: "Weekend", from: `${sat}T09:00`, to: `${addDays(sat, 1)}T20:00` }, { label: "Next 7 days", from: localInput(now, tz), to: `${addDays(today, 7)}T${localInput(now, tz).slice(11)}` },
  ];
  const header = <PageHeader title="Rental availability" subtitle="What is free to rent for a time range — booked, on hold (maintenance or damaged) and free, item by item." actions={<><LinkButton href="/rentals/calendar">Calendar</LinkButton><LinkButton href="/rentals">Rentals</LinkButton></>} />;
  if (!loc) return <div>{header}<EmptyState title="No rental fleet yet" hint="Choose the fleet location where the units kept for rent live, then set rates on the items you rent out." action={<div className="flex gap-2"><LinkButton href="/settings/rental" variant="primary">Choose fleet location</LinkButton><LinkButton href="/rentals/items">Rental items &amp; rates</LinkButton></div>} /></div>;
  const ok = end > start;
  const rows = ok ? await windowPricesTx(await getDb(), session, { locationId: loc, start, end, q }) : [];
  const sum = (k: "total" | "booked" | "onHold" | "free") => rows.reduce((a, r) => a + r[k], 0);
  const back = `from=${encodeURIComponent(fromIn)}&to=${encodeURIComponent(toIn)}&loc=${loc}`;
  return (
    <div>
      {header}
      <Toolbar>
        <form className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1 text-[12.5px] text-ink-soft">From <Input type="datetime-local" name="from" defaultValue={fromIn} className="!h-[30px] w-52" /></label>
          <label className="flex items-center gap-1 text-[12.5px] text-ink-soft">To <Input type="datetime-local" name="to" defaultValue={toIn} className="!h-[30px] w-52" /></label>
          {o.fleets.length > 1 ? <select name="loc" defaultValue={loc} className="h-[30px] rounded-md border border-line px-2 text-[13px]" aria-label="Fleet">{o.fleets.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select> : <input type="hidden" name="loc" value={loc} />}
          <Input name="q" defaultValue={q} placeholder="Name, SKU or barcode" className="!h-[30px] w-48" data-hotkey="search" />
          <Button type="submit" className="!h-[30px]">Show</Button>
        </form>
        <div className="flex flex-wrap gap-1">{presets.map((p) => <LinkButton key={p.label} href={`/rentals/availability?from=${encodeURIComponent(p.from)}&to=${encodeURIComponent(p.to)}&loc=${loc}${q ? `&q=${encodeURIComponent(q)}` : ""}`} variant={p.from === fromIn && p.to === toIn ? "primary" : "ghost"} className="!h-[28px] !px-2 !text-[12px]">{p.label}</LinkButton>)}</div>
      </Toolbar>
      {!ok ? <EmptyState title="The end must be after the start" /> : rows.length === 0 ? (q ? <EmptyState title="Nothing matches" hint="Try another name, SKU or barcode." /> : <EmptyState title="No rentable items" hint="Give the items you rent out their rates first." action={<LinkButton href="/rentals/items" variant="primary">Rental items &amp; rates</LinkButton>} />) : <>
        <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="In the fleet" value={sum("total")} /><Stat label="Booked" value={sum("booked")} tone="blue" /><Stat label="On hold" value={sum("onHold")} tone="amber" /><Stat label="Free" value={sum("free")} tone="green" />
        </div>
        <AvailabilityDesk rows={rows} start={fromIn} end={toIn} locationId={loc} sym={o.sym} back={back} canBook={can(session, "rental.create")} />
        <p className="mt-2 text-[12px] text-ink-soft">A unit still out past its end counts as booked until it comes back. Click a unit to see its bookings. Prices are for one unit before discount and tax.</p>
      </>}
    </div>
  );
}
