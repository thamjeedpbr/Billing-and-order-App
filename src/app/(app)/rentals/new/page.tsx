import { can, requirePermission } from "@/lib/auth/session";
import { rentalAddonList, rentalOptions, searchRentableTx, taxCategoryOptions } from "@/lib/services/rental-queries";
import { agentOptions } from "@/lib/services/commissions";
import { getDb } from "@/lib/db/client";
import { atLocalDate } from "@/lib/dates";
import { parsePrefill } from "@/lib/rental-prefill";
import { RentalEditor, type RentalPrefillView } from "@/components/rentals/RentalEditor";

/** New rental. Opened from the availability desk / calendar it is prefilled: ?start=&end=&loc=&items= (lib/rental-prefill). */
export default async function NewRentalPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("rental.create");
  const [o, addons, taxes, agents] = await Promise.all([rentalOptions(session), rentalAddonList(session, { activeOnly: true }), taxCategoryOptions(session), agentOptions(session)]);
  const p = parsePrefill(await searchParams);
  let prefill: RentalPrefillView | undefined;
  if (p.start || p.items.length) {
    const tz = session.business!.timeZone;
    const loc = p.locationId && o.fleets.some((f) => f.id === p.locationId) ? p.locationId : o.fleets[0]?.id;
    const start = p.start ? atLocalDate(p.start, tz) : new Date();
    const end = p.end ? atLocalDate(p.end, tz) : new Date(start.getTime() + 86400000);
    const found = loc && p.items.length ? await searchRentableTx(await getDb(), session, { locationId: loc, start, end, ids: [...new Set(p.items.map((i) => i.productId))], limit: 30 }) : [];
    const byId = new Map(found.map((f) => [f.id, f]));
    prefill = { start: p.start, end: p.end, locationId: loc ?? null, items: p.items.flatMap((i) => { const item = byId.get(i.productId); return item ? [{ item, qty: i.qty, serialId: i.serialId && item.units.some((u) => u.id === i.serialId) ? i.serialId : null }] : []; }) };
  }
  return <RentalEditor fleets={o.fleets} sym={o.sym} canEditPrice={can(session, "rental.edit_price")} taxes={taxes.map((x) => ({ id: x.id, name: x.name }))} prefill={prefill} agents={agents} insuranceDefault={o.settings.insuranceTerms}
    addonDefs={addons.map((a) => ({ id: a.id, name: a.name, productId: a.productId, product: a.product, pricing: a.pricing, flatPrice: a.flatPrice }))} />;
}
