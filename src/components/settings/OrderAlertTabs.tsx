import { LinkTabs } from "@/components/ui";

/** Settings › Order alerts: the shop's rules, how orders are accepted, and this device's own ring. */
export function OrderAlertTabs({ value, shop }: { value: "shop" | "accepting" | "device"; /** may change the shop's rules */ shop: boolean }) {
  if (!shop) return null;
  const to = { shop: "/settings/order-alerts", accepting: "/settings/order-alerts/accepting", device: "/settings/order-alerts/device" };
  return <LinkTabs label="Order alerts" value={value} href={(v) => to[v as keyof typeof to]} tabs={[{ value: "shop", label: "Alerts" }, { value: "accepting", label: "Accepting orders" }, { value: "device", label: "This device" }]} />;
}
