import { sql } from "drizzle-orm";
import { requirePermission, can } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { purchaseFormOptions } from "@/lib/services/purchase-options";
import { usedDeviceSettings } from "@/lib/services/used-devices-config";
import { BuyForm } from "@/components/used-devices/BuyForm";

/** Buy a phone (modules/used-devices.md §1): one save = the purchase, the stock unit, the details and the payment. */
export default async function BuyPhonePage() {
  const session = await requirePermission("used_devices.buy");
  const db = await getDb();
  const [{ locations, defaultLocationId, sym, methods, accounts }, brands] = await Promise.all([
    purchaseFormOptions(session),
    db.execute<{ name: string }>(sql`select distinct b.name from products p join brands b on b.id = p.brand_id where p.business_id = ${session.business!.id} and p.is_used and p.deleted_at is null order by b.name limit 200`),
  ]);
  return (
    <BuyForm
      settings={usedDeviceSettings(session.business!.settings)}
      locations={locations} defaultLocationId={defaultLocationId} sym={sym}
      methods={methods.filter((m) => m.kind !== "credit" && m.allowedInPurchase !== false).map((m) => ({ id: m.id, name: m.name }))}
      accounts={accounts.map((a) => ({ id: a.id, name: a.name }))}
      brands={brands.map((b) => b.name)}
      canSeeSeller={can(session, "used_devices.view_seller")}
    />
  );
}
