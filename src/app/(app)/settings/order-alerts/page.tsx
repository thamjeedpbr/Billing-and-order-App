import { and, eq } from "drizzle-orm";
import { requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { OrderAlertsForm } from "@/components/settings/OrderAlertsForm";
import { OrderAlertTabs } from "@/components/settings/OrderAlertTabs";
import { getDb, schema as s } from "@/lib/db/client";
import { orderAlertsOf, outsideOrders } from "@/lib/order-alerts";

/** Settings › Order alerts: which new orders ring, how, and for whom (modules/sales-orders.md §Order alerts). */
export default async function OrderAlertsPage() {
  const session = await requirePermission("settings.business");
  const b = session.business!, db = await getDb();
  const roles = await db.select({ id: s.roles.id, name: s.roles.name }).from(s.roles).where(and(eq(s.roles.businessId, b.id))).orderBy(s.roles.name);
  return (
    <div>
      <PageHeader title="Order alerts" subtitle="For the whole shop" tabs={<OrderAlertTabs value="shop" shop />} />
      <OrderAlertsForm initial={orderAlertsOf(b.settings as Record<string, unknown>)} roles={roles} store={outsideOrders(b.enabledModules)} />
    </div>
  );
}
