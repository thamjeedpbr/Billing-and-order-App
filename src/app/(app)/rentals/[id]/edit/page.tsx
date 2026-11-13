import { notFound, redirect } from "next/navigation";
import { can, requirePermission } from "@/lib/auth/session";
import { getRental, rentalOptions, taxCategoryOptions } from "@/lib/services/rental-queries";
import { ratesFor } from "@/lib/services/rental";
import { getDb } from "@/lib/db/client";
import { agentOptions } from "@/lib/services/commissions";
import { RentalEditor } from "@/components/rentals/RentalEditor";

/** Edit a quote or a confirmed (not yet handed over) rental. */
export default async function EditRentalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("rental.update");
  const [r, o, taxes, agents] = await Promise.all([getRental(session, Number(id)), rentalOptions(session), taxCategoryOptions(session), agentOptions(session)]);
  if (!r) notFound();
  if (r.status !== "draft" && r.status !== "confirmed") redirect(`/rentals/${r.id}`);
  const rates = await ratesFor(await getDb(), session.business!.id, r.lines.map((l) => Number(l.product_id)));
  const fleets = o.fleets.some((f) => f.id === r.locationId) ? o.fleets : [...o.fleets, { id: r.locationId, name: r.location?.name ?? "Fleet" }];
  return <RentalEditor fleets={fleets} sym={o.sym} canEditPrice={can(session, "rental.edit_price")} taxes={taxes.map((x) => ({ id: x.id, name: x.name }))} agents={agents} insuranceDefault={o.settings.insuranceTerms} initial={{
    id: r.id, rentNo: r.rentNo, status: r.status, contact: { id: r.contact!.id, name: r.contact!.name, mobile: r.contact!.mobile }, locationId: r.locationId,
    startAt: r.startAt.toISOString(), endAt: r.endAt.toISOString(), notes: r.notes, discountType: (r.discountType as "fixed" | "percentage" | null) ?? null, discountValue: r.discountValue,
    commissionAgentId: r.commissionAgentId ?? null, insuranceTerms: r.insuranceTerms ?? null,
    delivery: { required: !!r.delivery?.required, address: r.delivery?.address ?? null, charge: Number(r.delivery?.charge ?? 0), pickupCharge: Number(r.delivery?.pickupCharge ?? 0), at: r.delivery?.at ?? null, pickupAt: r.delivery?.pickupAt ?? null, taxCategoryId: r.delivery?.taxCategoryId ?? null, taxInclusive: r.delivery?.taxInclusive !== false },
    lines: r.lines.map((l) => ({ productId: Number(l.product_id), name: l.name, tracking: l.tracking === "unit" ? "unit" : "bulk", qty: l.qty, serialId: l.serial_id ? Number(l.serial_id) : null, serial: l.serial, insurance: l.insurance, deposit: l.deposit, priceOverride: l.price_override, overrideReason: l.override_reason,
      rates: (rates.get(Number(l.product_id)) ?? []).map((x) => ({ tier: x.tier, hours: x.hours, price: String(x.price) })).sort((a, b) => a.hours - b.hours),
      // a same-tier extension is re-priced (cheapest mix) when the rental is edited before hand over
      pricingMode: l.pricing_mode === "same_tier" ? "auto" : l.pricing_mode, breakdown: l.breakdown ?? [],
      ...(new Date(l.start_at).getTime() !== r.startAt.getTime() || new Date(l.end_at).getTime() !== r.endAt.getTime() ? { startAt: new Date(l.start_at).toISOString(), endAt: new Date(l.end_at).toISOString() } : {}) })),
  }} />;
}
