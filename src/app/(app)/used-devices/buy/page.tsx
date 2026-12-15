import { sql } from "drizzle-orm";
import { requirePermission, can } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { purchaseFormOptions } from "@/lib/services/purchase-options";
import { usedDeviceSettings } from "@/lib/services/used-devices-config";
import { modelOptions } from "@/lib/services/used-devices";
import { BuyForm } from "@/components/used-devices/BuyForm";

/** Buy a device (modules/used-devices.md §1, docs/30 §1): one save = the purchase, the stock unit, the details and the payment. */
export default async function BuyDevicePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const session = await requirePermission("used_devices.buy");
  const db = await getDb();
  const [{ locations, defaultLocationId, sym, methods, accounts }, brands, models] = await Promise.all([
    purchaseFormOptions(session),
    db.execute<{ name: string }>(sql`select distinct b.name from products p join brands b on b.id = p.brand_id where p.business_id = ${session.business!.id} and p.is_used and p.deleted_at is null order by b.name limit 200`),
    modelOptions(db, session),
  ]);
  return (
    <BuyForm
      settings={usedDeviceSettings(session.business!.settings)}
      locations={locations} defaultLocationId={defaultLocationId} sym={sym}
      methods={methods.filter((m) => m.kind !== "credit" && m.allowedInPurchase !== false).map((m) => ({ id: m.id, name: m.name, kind: m.kind, defaultAccountId: m.defaultAccountId, accountTypeId: m.accountTypeId }))}
      accounts={accounts.map((a) => ({ id: a.id, name: a.name, accountTypeId: a.accountTypeId }))}
      brands={brands.map((b) => b.name)} models={models}
      canSeeSeller={can(session, "used_devices.view_seller")}
      initialMobile={typeof sp.mobile === "string" ? sp.mobile.slice(0, 20) : ""} back={sp.back === "pos" ? "pos" : null}
    />
  );
}
