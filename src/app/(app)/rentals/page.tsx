import { Suspense } from "react";
import { can, ForbiddenError, requireSession, type Session } from "@/lib/auth/session";
import { EmptyState, LinkButton, LinkTabs, PageHeader, SearchBox, TableSkeleton, Toolbar } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";
import { hasFilters, listRentals, rentalCounts, rentalOptions, RENTAL_TABS, TAB_LABEL, type RentalFilters, type RentalTab } from "@/lib/services/rental-queries";
import { Button, Input, Select } from "@/components/ui";
import { RentalTable } from "@/components/rentals/RentalTable";
import { rentalsPage } from "./actions";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const num = (v: string) => (v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
/** The list's filters from the URL: from · to (booking window, YYYY-MM-DD) · customer · loc · delivery (yes/no) · due (1) · min · max. */
function filtersOf(sp: Record<string, string | string[] | undefined>): RentalFilters {
  const g = (k: string) => str(sp, k);
  const delivery = g("delivery");
  return { from: DAY.test(g("from")) ? g("from") : "", to: DAY.test(g("to")) ? g("to") : "", customer: g("customer"), loc: num(g("loc")), delivery: delivery === "yes" || delivery === "no" ? delivery : "", due: g("due") === "1", min: num(g("min")), max: num(g("max")) };
}
const addDays = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** Rentals list (modules/rental.md §Features 3). URL params: tab · q · the filters (filtersOf). */
export default async function RentalsPage({ searchParams }: { searchParams: SP }) {
  const session = await requireSession();
  if (!can(session, "rental.view_all") && !can(session, "rental.view_own")) throw new ForbiddenError("rental.view_own");
  const sp = await searchParams;
  const q = str(sp, "q"), tab = (RENTAL_TABS as readonly string[]).includes(str(sp, "tab")) ? (str(sp, "tab") as RentalTab) : "today";
  const f = filtersOf(sp);
  const fp = { from: f.from, to: f.to, customer: f.customer, loc: f.loc, delivery: f.delivery, due: f.due ? 1 : null, min: f.min, max: f.max };
  const link = linker("/rentals", { q, tab, ...fp }, { tab: "today" });
  const [counts, o] = await Promise.all([rentalCounts(session, f, q), rentalOptions(session)]);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: session.business!.timeZone }).format(new Date());
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  const presets = [
    { label: "Today", from: today, to: today }, { label: "Tomorrow", from: addDays(today, 1), to: addDays(today, 1) },
    { label: "This week", from: addDays(today, -((dow + 6) % 7)), to: addDays(today, 6 - ((dow + 6) % 7)) }, { label: "Next 7 days", from: today, to: addDays(today, 6) },
    { label: "This month", from: `${today.slice(0, 8)}01`, to: addDays(`${addDays(`${today.slice(0, 8)}28`, 4).slice(0, 8)}01`, -1) },
  ];
  const sym = session.business!.currencySymbol;
  const chips: Array<{ label: string; clear: Record<string, null> }> = [
    ...(f.from || f.to ? [{ label: `Booked ${f.from || "…"} → ${f.to || "…"}`, clear: { from: null, to: null } }] : []),
    ...(f.customer ? [{ label: `Customer: ${f.customer}`, clear: { customer: null } }] : []),
    ...(f.loc ? [{ label: `Fleet: ${o.fleets.find((l) => l.id === f.loc)?.name ?? f.loc}`, clear: { loc: null } }] : []),
    ...(f.delivery ? [{ label: f.delivery === "yes" ? "With delivery" : "No delivery", clear: { delivery: null } }] : []),
    ...(f.due ? [{ label: "Money due", clear: { due: null } }] : []),
    ...(f.min != null || f.max != null ? [{ label: `Amount ${f.min != null ? `${sym}${f.min}` : "…"} – ${f.max != null ? `${sym}${f.max}` : "…"}`, clear: { min: null, max: null } }] : []),
  ];
  const filtered = hasFilters(f);
  // the same fields in the "Filters" box (PC) and in the phone's filter sheet
  const fields = (<>
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Booked from</span><Input type="date" name="from" defaultValue={f.from} className="w-36" /></label>
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">to</span><Input type="date" name="to" defaultValue={f.to} className="w-36" /></label>
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Customer</span><Input name="customer" defaultValue={f.customer} placeholder="Name or mobile" className="w-40" /></label>
          {o.fleets.length > 1 && <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Fleet</span><Select name="loc" defaultValue={f.loc ?? ""} className="w-36"><option value="">All</option>{o.fleets.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></label>}
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Delivery</span><Select name="delivery" defaultValue={f.delivery} className="w-28"><option value="">Any</option><option value="yes">Yes</option><option value="no">No</option></Select></label>
          <label className="flex flex-col gap-0.5"><span className="text-[11px] text-ink-soft">Amount {sym}</span><span className="flex gap-1"><Input name="min" type="number" min={0} step="any" defaultValue={f.min ?? ""} placeholder="min" className="w-20" /><Input name="max" type="number" min={0} step="any" defaultValue={f.max ?? ""} placeholder="max" className="w-20" /></span></label>
          <label className="flex h-8 items-center gap-1.5"><input type="checkbox" name="due" value="1" defaultChecked={f.due} />Only with money due</label>
  </>);
  return (
    <div>
      <PageHeader title="Rentals" subtitle="Items out on rent, coming back, and quotes. Open one to hand over, extend, take back or settle."
        actions={<>
          {can(session, "rental.calendar") && <LinkButton href="/rentals/calendar"><Icon name="calendar" className="h-4 w-4" />Calendar</LinkButton>}
          {can(session, "rental.calendar") && <LinkButton href="/rentals/availability">Availability</LinkButton>}
          <LinkButton href="/rentals/reminders">Reminders</LinkButton>
          {(can(session, "rental.report.own") || can(session, "rental.report.all")) && <LinkButton href="/reports/rentals">Reports</LinkButton>}
          {can(session, "rental.rates.manage") && <LinkButton href="/rentals/items">Items & rates</LinkButton>}
          {can(session, "rental.settings") && <LinkButton href="/settings/rental" variant="ghost">Settings</LinkButton>}
          {can(session, "rental.create") && <LinkButton href="/rentals/new" variant="primary" hotkey="F2" data-hotkey="new"><Icon name="plus" className="h-4 w-4" />New rental</LinkButton>}
        </>} />
      <Toolbar filters={fields}>
        <form className="flex items-center gap-2"><SearchBox defaultValue={q} placeholder="Rent no, customer, mobile or serial" className="w-80" hidden={{ tab: tab !== "today" ? tab : undefined }} /></form>
        <div className="max-w-full overflow-x-auto [&_a]:whitespace-nowrap">
          <LinkTabs label="Rental status" value={tab} href={(v) => link({ tab: v })} tabs={RENTAL_TABS.map((t) => ({ value: t, label: t === "all" ? TAB_LABEL[t] : `${TAB_LABEL[t]}${counts[t] ? ` (${counts[t]})` : ""}` }))} />
        </div>
        {q && <LinkButton href={link({ q: "" })} variant="ghost">Clear</LinkButton>}
      </Toolbar>
      <details className="mb-2 max-sm:hidden rounded-md border border-line bg-white px-3 py-1.5 text-[12.5px]" open={filtered}>
        <summary className="cursor-pointer select-none font-semibold text-ink-soft">Filters{filtered ? ` (${chips.length})` : ""}</summary>
        <form className="mt-2 flex flex-wrap items-end gap-2" action="/rentals">
          {tab !== "today" && <input type="hidden" name="tab" value={tab} />}{q && <input type="hidden" name="q" value={q} />}
          {fields}
          <Button type="submit" variant="secondary">Apply</Button>
        </form>
        <div className="mt-2 flex flex-wrap items-center gap-1.5"><span className="text-[11px] text-ink-soft">Quick:</span>
          {presets.map((p) => <LinkButton key={p.label} href={link({ from: p.from, to: p.to })} variant={f.from === p.from && f.to === p.to ? "primary" : "ghost"} className="!h-6 !px-2 !text-[12px]">{p.label}</LinkButton>)}</div>
      </details>
      {chips.length > 0 && <div className="mb-2 flex flex-wrap items-center gap-1.5">{chips.map((c) => (
        <a key={c.label} href={link(c.clear)} className="inline-flex items-center gap-1 rounded-full border border-brand/30 bg-brand-soft px-2 py-0.5 text-[12px] text-brand-2 hover:bg-brand-soft/70" title="Remove">{c.label}<span aria-hidden>×</span></a>))}
        <a href={linker("/rentals", { q, tab }, { tab: "today" })()} className="text-[12px] text-ink-soft hover:underline">Clear all</a></div>}
      <Suspense key={`${tab}|${q}|${JSON.stringify(fp)}`} fallback={<TableSkeleton cols={6} />}><Grid session={session} tab={tab} q={q} filters={f} /></Suspense>
    </div>
  );
}

async function Grid({ session, tab, q, filters }: { session: Session; tab: RentalTab; q: string; filters: RentalFilters }) {
  const list = await listRentals(session, { tab, q, page: 1, pageSize: PAGE_SIZE, filters });
  const perms = { update: can(session, "rental.update"), money: can(session, "rental.handover"), cancel: can(session, "rental.cancel"), print: true, remove: can(session, "rental.delete") };
  return <RentalTable initial={list} loadMore={rentalsPage.bind(null, { tab, q, filters })} sym={session.business!.currencySymbol} perms={perms} shop={session.business!.name}
    empty={<EmptyState title={q || hasFilters(filters) ? "Nothing matches" : "Nothing here"} hint={q ? "Try another search." : "Rentals in this tab show here."} action={can(session, "rental.create") && !q ? <LinkButton href="/rentals/new" variant="primary">New rental</LinkButton> : undefined} />} />;
}
