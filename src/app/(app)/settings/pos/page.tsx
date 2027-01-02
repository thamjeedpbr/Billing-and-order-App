import { and, eq, isNull } from "drizzle-orm";
import { requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { PosSettingsForm } from "@/components/settings/PosSettingsForm";
import { getDb, schema as s } from "@/lib/db/client";
import { dayStartOf } from "@/lib/dates";
import { posOrdersOf, registerRequired } from "@/lib/pos-orders";
import { publicUpi } from "@/lib/services/public-docs";
import { taxWords } from "@/lib/tax-system";

/** Settings › POS settings: order now and pay later, what prints, the Weigh button, the cash register, the shop's day (docs/43 §3.1). */
export default async function PosSettingsPage() {
  const session = await requirePermission("settings.business");
  const b = session.business!, db = await getDb();
  const india = taxWords(b).country === "IN";
  const shops = india ? await db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, b.id), eq(s.locations.isActive, true), isNull(s.locations.deletedAt))).orderBy(s.locations.name) : [];
  // the shops whose order bill would have no code: nothing to pay into there
  const noUpi = (await Promise.all(shops.map(async (l) => ((await publicUpi(b.id, l.id)) ? null : l.name)))).filter((n): n is string => n !== null);
  return (
    <div>
      <PageHeader title="POS settings" subtitle="For the whole shop, on the Simple and the Classic POS" />
      <PosSettingsForm initial={{ orders: posOrdersOf(b.settings as Record<string, unknown>), requireRegister: registerRequired(b.settings as Record<string, unknown>), dayStart: dayStartOf(b) }} india={india} kitchen={!!b.enabledModules?.kitchen} recipes={!!b.enabledModules?.manufacturing} noUpi={noUpi} allNoUpi={shops.length > 0 && noUpi.length === shops.length} />
    </div>
  );
}
