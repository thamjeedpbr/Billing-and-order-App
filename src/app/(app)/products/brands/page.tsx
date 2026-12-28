import { can, requirePermission } from "@/lib/auth/session";
import { getCrudConfig } from "@/lib/crud/registry";
import { getSimple } from "@/lib/crud/simple";
import { saveSimpleAction } from "@/lib/crud/actions";
import { brandList } from "@/lib/services/brand-models";
import { PageHeader, SidePanel } from "@/components/ui";
import { SimpleForm } from "@/components/crud/SimpleForm";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { ProductTabs } from "@/components/products/ProductTabs";
import { BrandModels } from "@/components/products/BrandModels";

const PATH = "/products/brands";

/** Products › Brands and models: one list for products and repair jobs, the same in every branch. */
export default async function BrandsPage({ searchParams }: { searchParams: SP }) {
  const cfg = getCrudConfig("brands");
  const session = await requirePermission(cfg.permissions.view);
  const sp = await searchParams;
  const canEdit = can(session, cfg.permissions.update);
  const editId = typeof sp.edit === "string" && canEdit ? Number(sp.edit) : null;
  const [brands, initial] = await Promise.all([brandList(session), editId ? getSimple(cfg, session, editId) : null]);
  const models = brands.reduce((n, b) => n + b.models.length, 0);
  return (
    <div>
      <PageHeader title="Brands and models" subtitle={`${brands.length} brands, ${models} models`} tabs={<ProductTabs current={PATH} />} />
      <p className="mb-2 text-[12.5px] text-ink-soft">One list for products and repair jobs, the same in every branch.</p>
      <BrandModels brands={brands} canEdit={canEdit} focusNew={sp.new === "1"} />
      {editId && initial && (
        <SidePanel title="Edit brand" subtitle="Brands and models" closeHref={PATH}>
          <SimpleForm action={saveSimpleAction.bind(null, "brands", editId, PATH)} fields={cfg.fields.map((f) => ({ ...f, wordsFor: undefined, options: undefined }))} initial={initial} path={PATH} />
        </SidePanel>
      )}
    </div>
  );
}
