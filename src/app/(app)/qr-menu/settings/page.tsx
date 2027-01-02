import { eq } from "drizzle-orm";
import { can } from "@/lib/auth/session";
import { getDb, schema as s } from "@/lib/db/client";
import { linkOrigin } from "@/lib/link-origin";
import { qrMenuSettings } from "@/lib/qr-menu/rules";
import { storeImageUrl } from "@/lib/store/images";
import { MenuSettings } from "@/components/qr-menu/MenuSettings";
import { razorpayReady } from "@/lib/services/online-pay-settings";
import { qrGate } from "../gate";

export const dynamic = "force-dynamic";

/** docs/41 §3a — the menu's name, line and icon, how guests order, and whether it offers to install. */
export default async function QrMenuSettingsPage() {
  const g = await qrGate("QR menu settings");
  if (!g.ok) return g.block;
  const bid = g.session.business!.id;
  const [[b], origin, keys] = await Promise.all([
    (await getDb()).select({ name: s.businesses.name, settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid)), linkOrigin(bid), razorpayReady(bid)]);
  const st = qrMenuSettings(b!.settings as Record<string, unknown> | null);
  return <MenuSettings initial={{ shopName: st.shopName, tagline: st.tagline, install: st.install, order: st.order }} keys={keys} canPayKeys={can(g.session, "ecommerce.payments")} hours={!!g.session.business!.enabledModules?.ecommerce} business={b!.name} icon={storeImageUrl(st.iconKey)} color={st.colors.header} link={st.shopToken ? `${origin}/m/${st.shopToken}` : null} canEdit={can(g.session, "qr_menu.settings")} />;
}
