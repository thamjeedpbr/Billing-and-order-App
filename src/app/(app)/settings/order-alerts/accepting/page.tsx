import { requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { OrderAcceptForm } from "@/components/settings/OrderAcceptForm";
import { OrderAlertTabs } from "@/components/settings/OrderAlertTabs";
import { orderAcceptOf, outsideOrders } from "@/lib/order-alerts";

/** Settings › Order alerts › Accepting orders (modules/sales-orders.md §Accepting orders). */
export default async function OrderAcceptPage() {
  const session = await requirePermission("settings.business");
  const b = session.business!;
  return (
    <div>
      <PageHeader title="Accepting orders" subtitle="For the whole shop" tabs={<OrderAlertTabs value="accepting" shop />} back={{ href: "/settings/order-alerts", label: "Order alerts" }} />
      <OrderAcceptForm initial={orderAcceptOf(b.settings as Record<string, unknown>)} store={outsideOrders(b.enabledModules)} />
    </div>
  );
}
