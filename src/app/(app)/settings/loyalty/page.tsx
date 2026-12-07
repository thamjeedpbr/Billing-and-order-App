import { and, asc, eq, isNull } from "drizzle-orm";
import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { Alert, PageHeader } from "@/components/ui";
import { loyaltySettings } from "@/lib/loyalty-config";
import { listLoyaltyRules } from "@/lib/services/loyalty";
import { LoyaltySettingsForm } from "@/components/loyalty/LoyaltySettingsForm";

/** Settings › Loyalty (modules/loyalty.md §2–3, mock-up docs/mockups/loyalty.html §1). Stored in businesses.settings.loyalty. */
export default async function LoyaltySettingsPage() {
  const session = await requirePermission("loyalty.settings");
  const bid = session.business!.id;
  const db = await getDb();
  const [rules, cats] = await Promise.all([
    listLoyaltyRules(db, bid),
    db.select({ id: s.categories.id, name: s.categories.name, parentId: s.categories.parentId }).from(s.categories)
      .where(and(eq(s.categories.businessId, bid), isNull(s.categories.deletedAt))).orderBy(asc(s.categories.sortOrder), asc(s.categories.name)),
  ]);
  const cfg = loyaltySettings(session.business!.settings as Record<string, unknown>);
  const on = Boolean((session.business!.enabledModules as Record<string, unknown> | null)?.loyalty);
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Loyalty points" subtitle="How customers earn points on what they buy, and how they spend them" />
      {!on && <div className="mb-3"><Alert tone="info">The Loyalty points module is off. Switch it on in Settings › Modules; nothing is earned until then.</Alert></div>}
      <LoyaltySettingsForm initial={cfg} rules={rules} categories={cats.map((c) => ({ id: c.id, name: c.name, parentId: c.parentId }))} sym={session.business!.currencySymbol ?? ""} />
    </div>
  );
}
