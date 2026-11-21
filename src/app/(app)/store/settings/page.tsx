import { can } from "@/lib/auth/session";
import { storeSettingsView } from "@/lib/services/store";
import { StoreSettingsForm } from "@/components/store/StoreSettingsForm";
import { storeGate } from "../gate";

export const dynamic = "force-dynamic";

/** docs/27 — Store settings (mock-up screen 6). */
export default async function StoreSettingsPage() {
  const g = await storeGate("Store settings", "ecommerce.manage");
  if (!g.ok) return g.block;
  const { session } = g;
  const v = await storeSettingsView(session);
  return <StoreSettingsForm initial={v.settings} businessName={v.businessName} locations={v.locations} timeZone={session.business!.timeZone} sym={session.business!.currencySymbol} canManage={can(session, "ecommerce.manage")} />;
}
