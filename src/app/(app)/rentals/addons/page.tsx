import { requirePermission } from "@/lib/auth/session";
import { LinkButton, PageHeader } from "@/components/ui";
import { rentalAddonList, rentalItems } from "@/lib/services/rental-queries";
import { AddonsEditor } from "@/components/rentals/AddonsEditor";

/** Rental add-ons (modules/rental.md §Features 6): general ones and ones tied to an item; free, flat or per tier. */
export default async function RentalAddonsPage() {
  const session = await requirePermission("rental.addons.manage");
  const [addons, items] = await Promise.all([rentalAddonList(session), rentalItems(session, {})]);
  return (
    <div>
      <PageHeader title="Rental add-ons" subtitle="Extras that go with a rental — lens, tripod, charger, delivery helper. Free, a flat price, or a price per tier."
        actions={<><LinkButton href="/rentals/items">Items & rates</LinkButton><LinkButton href="/rentals">Rentals</LinkButton></>} />
      <AddonsEditor addons={addons} products={items.filter((i) => i.isRentable).map((i) => ({ id: i.id, name: i.name }))} sym={session.business!.currencySymbol} />
    </div>
  );
}
