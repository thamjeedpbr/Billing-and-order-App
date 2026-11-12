import { requirePermission } from "@/lib/auth/session";
import { LinkButton, PageHeader } from "@/components/ui";
import { holdsView } from "@/lib/services/rental-queries";
import { HoldsEditor } from "@/components/rentals/HoldsEditor";

/** Maintenance holds (modules/rental.md §Features 5): block a unit for a time range; it can't be booked meanwhile. */
export default async function RentalHoldsPage() {
  const session = await requirePermission("rental.holds.manage");
  const v = await holdsView(session);
  return (
    <div>
      <PageHeader title="Maintenance holds" subtitle="Take a unit out of service for a time (cleaning, repair, servicing). It can't be booked while the hold runs."
        actions={<><LinkButton href="/rentals/calendar">Calendar</LinkButton><LinkButton href="/rentals/items">Items & rates</LinkButton></>} />
      <HoldsEditor units={v.units} holds={v.holds} />
    </div>
  );
}
