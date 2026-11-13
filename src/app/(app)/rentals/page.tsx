import { Suspense } from "react";
import { can, ForbiddenError, requireSession, type Session } from "@/lib/auth/session";
import { EmptyState, LinkButton, LinkTabs, PageHeader, SearchBox, TableSkeleton, Toolbar } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";
import { listRentals, rentalCounts, RENTAL_TABS, TAB_LABEL, type RentalTab } from "@/lib/services/rental-queries";
import { RentalTable } from "@/components/rentals/RentalTable";
import { rentalsPage } from "./actions";

/** Rentals list (modules/rental.md §Features 3). URL params: tab · q. */
export default async function RentalsPage({ searchParams }: { searchParams: SP }) {
  const session = await requireSession();
  if (!can(session, "rental.view_all") && !can(session, "rental.view_own")) throw new ForbiddenError("rental.view_own");
  const sp = await searchParams;
  const q = str(sp, "q"), tab = (RENTAL_TABS as readonly string[]).includes(str(sp, "tab")) ? (str(sp, "tab") as RentalTab) : "today";
  const link = linker("/rentals", { q, tab }, { tab: "today" });
  const counts = await rentalCounts(session);
  return (
    <div>
      <PageHeader title="Rentals" subtitle="Items out on rent, coming back, and quotes. Open one to hand over, extend, take back or settle."
        actions={<>
          {can(session, "rental.calendar") && <LinkButton href="/rentals/calendar"><Icon name="calendar" className="h-4 w-4" />Calendar</LinkButton>}
          <LinkButton href="/rentals/reminders">Reminders</LinkButton>
          {(can(session, "rental.report.own") || can(session, "rental.report.all")) && <LinkButton href="/rentals/reports">Reports</LinkButton>}
          {can(session, "rental.rates.manage") && <LinkButton href="/rentals/items">Items & rates</LinkButton>}
          {can(session, "rental.settings") && <LinkButton href="/settings/rental" variant="ghost">Settings</LinkButton>}
          {can(session, "rental.create") && <LinkButton href="/rentals/new" variant="primary" hotkey="F2" data-hotkey="new"><Icon name="plus" className="h-4 w-4" />New rental</LinkButton>}
        </>} />
      <Toolbar>
        <form className="flex items-center gap-2"><SearchBox defaultValue={q} placeholder="Rent no, customer, mobile or serial" className="w-80" hidden={{ tab: tab !== "today" ? tab : undefined }} /></form>
        <div className="max-w-full overflow-x-auto [&_a]:whitespace-nowrap">
          <LinkTabs label="Rental status" value={tab} href={(v) => link({ tab: v })} tabs={RENTAL_TABS.map((t) => ({ value: t, label: t === "all" ? TAB_LABEL[t] : `${TAB_LABEL[t]}${counts[t] ? ` (${counts[t]})` : ""}` }))} />
        </div>
        {q && <LinkButton href={link({ q: "" })} variant="ghost">Clear</LinkButton>}
      </Toolbar>
      <Suspense key={`${tab}|${q}`} fallback={<TableSkeleton cols={6} />}><Grid session={session} tab={tab} q={q} /></Suspense>
    </div>
  );
}

async function Grid({ session, tab, q }: { session: Session; tab: RentalTab; q: string }) {
  const list = await listRentals(session, { tab, q, page: 1, pageSize: PAGE_SIZE });
  return <RentalTable initial={list} loadMore={rentalsPage.bind(null, { tab, q })} sym={session.business!.currencySymbol}
    empty={<EmptyState title={q ? "Nothing matches" : "Nothing here"} hint={q ? "Try another search." : "Rentals in this tab show here."} action={can(session, "rental.create") && !q ? <LinkButton href="/rentals/new" variant="primary">New rental</LinkButton> : undefined} />} />;
}
