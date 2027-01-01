import { can, requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { OrderRingForm } from "@/components/settings/OrderRingForm";
import { outsideOrders } from "@/lib/order-alerts";
import { androidPush, pushKeys } from "@/lib/services/push";
import { OrderAlertTabs } from "@/components/settings/OrderAlertTabs";

/** Settings › Order ring on this device: anyone who sees orders sets their own phone, tablet or PC. */
export default async function OrderRingPage() {
  const session = await requirePermission("sales_order.view_all");
  const shop = can(session, "settings.business");
  const push = outsideOrders(session.business?.enabledModules) && !session.impersonatedBy ? (await pushKeys())?.publicKey ?? null : null;
  const app = push ? await androidPush() : null;
  return (
    <div>
      <PageHeader title="This device" subtitle="How orders ring on this phone, tablet or PC" tabs={shop ? <OrderAlertTabs value="device" shop /> : undefined} back={shop ? { href: "/settings/order-alerts", label: "Order alerts" } : undefined} />
      <OrderRingForm push={push} app={app} />
    </div>
  );
}
