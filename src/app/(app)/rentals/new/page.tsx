import { can, requirePermission } from "@/lib/auth/session";
import { rentalAddonList, rentalOptions } from "@/lib/services/rental-queries";
import { RentalEditor } from "@/components/rentals/RentalEditor";

export default async function NewRentalPage() {
  const session = await requirePermission("rental.create");
  const [o, addons] = await Promise.all([rentalOptions(session), rentalAddonList(session, { activeOnly: true })]);
  return <RentalEditor fleets={o.fleets} sym={o.sym} canEditPrice={can(session, "rental.edit_price")} addonDefs={addons.map((a) => ({ id: a.id, name: a.name, productId: a.productId, product: a.product, pricing: a.pricing, flatPrice: a.flatPrice }))} />;
}
