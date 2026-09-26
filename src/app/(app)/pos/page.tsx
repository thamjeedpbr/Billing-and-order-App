import { requirePermission, can } from "@/lib/auth/session";
import { posCatalog, parkedSales, searchCustomersAction } from "@/lib/services/sales";
import { currentRegister } from "@/lib/services/register";
import { pendingOrders, listKitchenStations } from "@/lib/services/sales-orders";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { getDb, schema as s } from "@/lib/db/client";
import { eq } from "drizzle-orm";
import { PosScreen } from "@/components/pos/PosScreen";
import { liveTopic } from "@/lib/live";
import { EmptyState, LinkButton } from "@/components/ui";
import { saleUiSettings } from "@/lib/sale-settings";

export default async function PosPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("pos.access");
  const sp = await searchParams;
  const preId = Number(sp.customer) || null;
  const initialDraftId = Number(sp.draftId || sp.edit) || null;
  const locationId = session.user.defaultLocationId ?? session.locationIds[0] ?? null;
  if (!locationId) return <EmptyState title="No location assigned" hint="Ask an admin to give your user a default location (Settings → Users)." action={<LinkButton href="/dashboard">Back</LinkButton>} />;
  const db = await getDb();
  const [loc, catalog, parked, pre, reg, pending, stations, topic] = await Promise.all([
    db.query.locations.findFirst({ where: eq(s.locations.id, locationId) }),
    posCatalog(session, locationId),
    parkedSales(session, locationId),
    preId ? db.query.contacts.findFirst({ where: eq(s.contacts.id, preId) }) : Promise.resolve(null),
    currentRegister(session),
    pendingOrders(session, locationId),
    listKitchenStations(session, locationId),
    liveTopic(locationId),
  ]);
  const initialCustomer = pre && pre.businessId === session.business!.id && !pre.isDefault ? (await searchCustomersAction(pre.mobile ?? pre.displayName)).find((c) => c.id === pre.id) ?? null : null;
  const pos = (session.business!.settings as Record<string, Record<string, unknown>> | null)?.pos ?? {};
  return <PosScreen register={reg ? { id: reg.id, openedAt: reg.openedAt.toISOString(), cash: reg.totals.cashNet, sales: reg.totals.sales } : null} requireRegister={pos.require_register === true} liveTopic={topic} initialCustomer={initialCustomer} initialDraftId={initialDraftId} catalog={catalog} parked={parked} pendingOrders={pending} stations={stations} locationId={locationId} locationName={loc?.name ?? ""} sym={session.business!.currencySymbol} defaultPriceGroupId={null} roundToWhole={pos.round_to_whole === true} defaultBillDiscount={saleUiSettings(session.business!.settings).posBillDiscount}
    can={{ discount: can(session, "pos.discount"), editPrice: can(session, "pos.edit_price"), credit: can(session, "sale.credit_sale"), park: can(session, "pos.draft") || can(session, "pos.suspend"), changePriceGroup: can(session, "pos.change_price_group") }} />;
}
