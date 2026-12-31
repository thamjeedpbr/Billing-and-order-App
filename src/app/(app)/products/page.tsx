import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listProducts, productCategoryCounts } from "@/lib/services/products";
import { productsPage } from "@/lib/services/list-actions";
import { ProductTabs } from "@/components/products/ProductTabs";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, Select, TableSkeleton, Toolbar, ToolbarSearch } from "@/components/ui";
import { ScanSearch } from "@/components/shared/ScanSearch";
import { ProductTable } from "@/components/tables/ProductTable";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";

export default async function ProductsPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("product.view");
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "active") as "active" | "inactive" | "all", flag = str(sp, "flag") as "" | "kitchen" | "weight", sort = str(sp, "sort", "-id");
  const stockRaw = str(sp, "stock"), stock: "" | "out" | "low" = stockRaw === "out" || stockRaw === "low" ? stockRaw : "";
  const category = str(sp, "category"), categoryId = Number(category) || undefined; // -1 = no category
  const params = { search: q, status, flag: flag || undefined, stock: stock || undefined, categoryId, sort };
  const link = linker("/products", { q, status, flag, stock, category, sort }, { status: "active", sort: "-id" });
  // products per category under the other filters, shown in the category picker
  const counts = await productCategoryCounts(session, { search: q, status, flag: flag || undefined, stock: stock || undefined });
  const n = (v: number) => v.toLocaleString();
  return (
    <div>
      <PageHeader title="Products" tabs={<ProductTabs current="/products" />} actions={
        can(session, "product.create") && <LinkButton href="/products/new" variant="primary" hotkey="F2" data-hotkey="new">New product</LinkButton>} />
      <Toolbar>
        <form className="flex gap-1.5"><ToolbarSearch><ScanSearch><SearchBox defaultValue={q} placeholder="Search name, SKU, barcode…" className="w-64" hidden={{ status: status !== "active" ? status : undefined, flag: flag || undefined, sort: sort !== "-id" ? sort : undefined }} /></ScanSearch></ToolbarSearch>
          <Select name="category" defaultValue={category} className="!w-60" aria-label="Category">
            <option value="">All categories · {n(counts.total)}</option>
            {counts.categories.map((c) => <option key={c.id} value={c.id}>{c.name} · {n(c.n)}</option>)}
            {counts.uncategorized > 0 && <option value="-1">No category · {n(counts.uncategorized)}</option>}
          </Select>
          <Select name="stock" defaultValue={stock} className="!w-36" aria-label="Stock"><option value="">Any stock</option><option value="low">Low stock</option><option value="out">Out of stock</option></Select>
          <Button type="submit" variant="secondary">Find</Button>{(q || category || stock) && <LinkButton href={link({ q: "", category: "", stock: "" })} variant="ghost">Clear</LinkButton>}</form>
        <span className="ml-auto" />
        <Segmented value={flag} href={(v) => link({ flag: v })} options={[{ value: "", label: "All items" }, ...(session.business!.enabledModules?.kitchen || flag === "kitchen" ? [{ value: "kitchen", label: "✂ Kitchen", tone: "amber" as const }] : []), { value: "weight", label: "⚖ Weighed", tone: "blue" }]} />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "active", label: "Active", tone: "green" }, { value: "inactive", label: "Inactive", tone: "red" }, { value: "all", label: "All" }]} />
        {can(session, "product.edit_prices") && <LinkButton href="/inventory/prices" variant="secondary">Price update</LinkButton>}
        {can(session, "product.print_labels") && <LinkButton href="/products/labels" variant="secondary">Labels</LinkButton>}
        {can(session, "product.import") && can(session, "product.create") && <LinkButton href="/products/import" variant="secondary">Import</LinkButton>}
      </Toolbar>
      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={5} />}><Grid session={session} params={params} sort={sort} sortLink={link({ sort: "__SORT__" })} q={q} /></Suspense>
    </div>
  );
}
async function Grid({ session, params, sort, sortLink, q }: { session: Session; params: Parameters<typeof listProducts>[1]; sort: string; sortLink: string; q: string }) {
  const list = await listProducts(session, { ...params, page: 1, pageSize: PAGE_SIZE });
  const filtered = !!(q || params.stock || params.categoryId || params.flag || (params.status && params.status !== "active"));
  return <ProductTable initial={list} loadMore={productsPage.bind(null, params)} sort={sort} sortLink={sortLink} sym={session.business!.currencySymbol} canEdit={can(session, "product.update")} canLabels={can(session, "product.print_labels")} canMenu={can(session, "qr_menu.arrange")}
    empty={<EmptyState title={filtered ? "Nothing matches" : "No products yet"} hint={filtered ? "Change the search or the filters." : "Add units and categories first, then products."} action={!filtered && can(session, "product.create") ? <LinkButton href="/products/new" variant="primary">Add the first product</LinkButton> : undefined} />} />;
}
