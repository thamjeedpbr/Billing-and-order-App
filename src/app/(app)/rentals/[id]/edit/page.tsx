import { notFound, redirect } from "next/navigation";
import { can, requirePermission } from "@/lib/auth/session";
import { getRental, rentalOptions } from "@/lib/services/rental-queries";
import { RentalEditor } from "@/components/rentals/RentalEditor";

/** Edit a quote or a confirmed (not yet handed over) rental. */
export default async function EditRentalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("rental.update");
  const [r, o] = await Promise.all([getRental(session, Number(id)), rentalOptions(session)]);
  if (!r) notFound();
  if (r.status !== "draft" && r.status !== "confirmed") redirect(`/rentals/${r.id}`);
  const fleets = o.fleets.some((f) => f.id === r.locationId) ? o.fleets : [...o.fleets, { id: r.locationId, name: r.location?.name ?? "Fleet" }];
  return <RentalEditor fleets={fleets} sym={o.sym} canEditPrice={can(session, "rental.edit_price")} initial={{
    id: r.id, rentNo: r.rentNo, status: r.status, contact: { id: r.contact!.id, name: r.contact!.name, mobile: r.contact!.mobile }, locationId: r.locationId,
    startAt: r.startAt.toISOString(), endAt: r.endAt.toISOString(), notes: r.notes, discountType: (r.discountType as "fixed" | "percentage" | null) ?? null, discountValue: r.discountValue,
    delivery: { required: !!r.delivery?.required, address: r.delivery?.address ?? null, charge: Number(r.delivery?.charge ?? 0), pickupCharge: Number(r.delivery?.pickupCharge ?? 0) },
    lines: r.lines.map((l) => ({ productId: Number(l.product_id), name: l.name, tracking: l.tracking === "unit" ? "unit" : "bulk", qty: l.qty, serialId: l.serial_id ? Number(l.serial_id) : null, serial: l.serial, insurance: l.insurance, deposit: l.deposit, priceOverride: l.price_override, overrideReason: l.override_reason })),
  }} />;
}
