import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listProducts, productCategoryCounts } from "@/lib/services/products";
import { productsPage } from "@/lib/services/list-actions";
import { ProductTabs } from "@/components/products/ProductTabs";
import { Badge, Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, Select, TableSkeleton, Toolbar } from "@/components/ui";
import { ProductTable } from "@/components/tables/ProductTable";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";

export default async function ProductsPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("product.view");
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "active") as "active" | "inactive" | "all", flag = str(sp, "flag") as "" | "kitchen" | "weight", sort = str(sp, "sort", "-id");
  const category = str(sp, "category"), categoryId = Number(category) || undefined; // -1 = no category
  const params = { search: q, status, flag: flag || undefined, categoryId, sort };
  const link = linker("/products", { q, status, flag, category, sort }, { status: "active", sort: "-id" });
  // products per category under the other filters: the picker's numbers and the count beside the title
  const counts = await productCategoryCounts(session, { search: q, status, flag: flag || undefined });
  const shown = categoryId === -1 ? counts.uncategorized : categoryId ? counts.categories.find((c) => c.id === categoryId)?.n ?? 0 : counts.total;
  return (
    <div>
      <PageHeader title="Products" badge={<Badge tone="blue">{shown.toLocaleString()} {shown === 1 ? "product" : "products"}</Badge>} tabs={<ProductTabs current="/products" />} actions={<>
        {can(session, "product.edit_prices") && <LinkButton href="/inventory/prices" variant="secondary">Price update</LinkButton>}
        {can(session, "product.print_labels") && <LinkButton href="/products/labels" variant="secondary">Labels</LinkButton>}
        {can(session, "product.import") && can(session, "product.create") && <LinkButton href="/products/import" variant="secondary">Import</LinkButton>}
        {can(session, "product.create") && <LinkButton href="/products/new" variant="primary" hotkey="F2" data-hotkey="new">New product</LinkButton>}</>} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search name, SKU, HS code…" className="w-80" hidden={{ status: status !== "active" ? status : undefined, flag: flag || undefined, sort: sort !== "-id" ? sort : undefined }} />
          <Select name="category" defaultValue={category} className="!w-52" aria-label="Category">
            <option value="">All categories ({counts.total})</option>
            {counts.categories.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.n})</option>)}
            {counts.uncategorized > 0 && <option value="-1">No category ({counts.uncategorized})</option>}
          </Select>
          <Button type="submit" variant="secondary">Find</Button>{(q || category) && <LinkButton href={link({ q: "", category: "" })} variant="ghost">Clear</LinkButton>}</form>
        <span className="ml-auto" />
        <Segmented value={flag} href={(v) => link({ flag: v })} options={[{ value: "", label: "All items" }, ...(session.business!.enabledModules?.kitchen || flag === "kitchen" ? [{ value: "kitchen", label: "✂ Kitchen", tone: "amber" as const }] : []), { value: "weight", label: "⚖ Weighed", tone: "blue" }]} />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "active", label: "Active", tone: "green" }, { value: "inactive", label: "Inactive", tone: "red" }, { value: "all", label: "All" }]} />
      </Toolbar>
      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={5} />}><Grid session={session} params={params} sort={sort} sortLink={link({ sort: "__SORT__" })} q={q} /></Suspense>
    </div>
  );
}
async function Grid({ session, params, sort, sortLink, q }: { session: Session; params: Parameters<typeof listProducts>[1]; sort: string; sortLink: string; q: string }) {
  const list = await listProducts(session, { ...params, page: 1, pageSize: PAGE_SIZE });
  return <ProductTable initial={list} loadMore={productsPage.bind(null, params)} sort={sort} sortLink={sortLink} sym={session.business!.currencySymbol} canEdit={can(session, "product.update")} canLabels={can(session, "product.print_labels")}
    empty={<EmptyState title={q ? "No matches" : "No products yet"} hint="Add units and categories first, then products." action={!q && can(session, "product.create") ? <LinkButton href="/products/new" variant="primary">Add the first product</LinkButton> : undefined} />} />;
}
