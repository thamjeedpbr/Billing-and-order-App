import { can, requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { getDb } from "@/lib/db/client";
import { duplicateGroups, oversold, syncIssues } from "@/lib/services/duplicates";
import { ConflictsView } from "@/components/settings/ConflictsView";

/**
 * Settings › Conflicts (docs/18 §9, B3d): what PCs and the website made apart that clash — possible duplicates to merge,
 * SKUs changed on arrival, rows sync couldn't apply, and stock sold below zero. On every node.
 */
export const dynamic = "force-dynamic";
export default async function ConflictsPage() {
  const session = await requirePermission("settings.conflicts");
  const bid = session.business!.id;
  const db = await getDb();
  const [dups, issues, below] = await Promise.all([duplicateGroups(db, bid), syncIssues(db, bid), oversold(db, bid)]);
  return (
    <div>
      <PageHeader title="Conflicts" subtitle="Records made on two PCs (or a PC and the website) while apart that need a look" />
      <ConflictsView
        groups={dups}
        issues={issues}
        oversold={below.map((r) => ({ ...r, variation_id: Number(r.variation_id), location_id: Number(r.location_id), product_id: Number(r.product_id) }))}
        canMergeProducts={can(session, "product.merge")}
        canMergeCustomers={can(session, "contact.customer.merge")}
        canAdjust={can(session, "stock.adjust.create")}
      />
    </div>
  );
}
