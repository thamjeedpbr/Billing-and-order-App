import { requirePermission, can } from "@/lib/auth/session";
import { listProducts } from "@/lib/services/products";
import { productsPage } from "@/lib/services/list-actions";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, Toolbar } from "@/components/ui";
import { ProductTable } from "@/components/tables/ProductTable";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";

export default async function ProductsPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("product.view");
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "active") as "active" | "inactive" | "all", flag = str(sp, "flag") as "" | "kitchen" | "weight", sort = str(sp, "sort", "-id");
  const params = { search: q, status, flag: flag || undefined, sort };
  const list = await listProducts(session, { ...params, page: 1, pageSize: PAGE_SIZE });
  const sym = session.business!.currencySymbol;
  const link = linker("/products", { q, status, flag, sort }, { status: "active", sort: "-id" });
  return (
    <div>
      <PageHeader title="Products" subtitle={`${list.total} records`} actions={<>
        <LinkButton href="/products/categories">Categories</LinkButton><LinkButton href="/products/units">Units</LinkButton><LinkButton href="/products/price-groups">Price groups</LinkButton>
        {can(session, "product.create") && <LinkButton href="/products/new" variant="primary" hotkey="F2" data-hotkey="new">New product</LinkButton>}</>} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search name, SKU, HSN…" className="w-80" hidden={{ status: status !== "active" ? status : undefined, flag: flag || undefined }} /><Button type="submit" variant="secondary">Find</Button>{q && <LinkButton href={link({ q: "" })} variant="ghost">Clear</LinkButton>}</form>
        <span className="ml-auto" />
        <Segmented value={flag} href={(v) => link({ flag: v })} options={[{ value: "", label: "All items" }, { value: "kitchen", label: "✂ Kitchen", tone: "amber" }, { value: "weight", label: "⚖ Weighed", tone: "blue" }]} />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "active", label: "Active", tone: "green" }, { value: "inactive", label: "Inactive", tone: "red" }, { value: "all", label: "All" }]} />
      </Toolbar>
      <ProductTable initial={list} loadMore={productsPage.bind(null, params)} sort={sort} sortLink={link({ sort: "__SORT__" })} sym={sym}
        empty={<EmptyState title={q ? "No matches" : "No products yet"} hint="Add units and categories first, then products." action={!q && can(session, "product.create") ? <LinkButton href="/products/new" variant="primary">Add the first product</LinkButton> : undefined} />} />
    </div>
  );
}
