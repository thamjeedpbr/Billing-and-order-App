import { can } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { listCategoryListings } from "@/lib/services/store";
import { CategoryListings } from "@/components/store/CategoryListings";
import { storeGate } from "../gate";

export const dynamic = "force-dynamic";

/** docs/27 — Online categories (mock-up screen 4). */
export default async function OnlineCategoriesPage() {
  const g = await storeGate("Online categories", "ecommerce.view");
  if (!g.ok) return g.block;
  const { session } = g;
  const rows = await listCategoryListings(session);
  return (
    <div className="flex flex-col gap-1">
      <PageHeader title="Online categories" subtitle="The same categories as in Products. Switch on the ones your website or app lists." />
      <CategoryListings rows={rows} canManage={can(session, "ecommerce.catalog")} canCreate={can(session, "product.categories.manage")} />
    </div>
  );
}
