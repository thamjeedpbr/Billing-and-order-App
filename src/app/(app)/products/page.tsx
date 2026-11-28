import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listProducts } from "@/lib/services/products";
import { productsPage } from "@/lib/services/list-actions";
import { ProductTabs } from "@/components/products/ProductTabs";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, TableSkeleton, Toolbar } from "@/components/ui";
import { ProductTable } from "@/components/tables/ProductTable";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";

export default async function ProductsPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("product.view");
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "active") as "active" | "inactive" | "all", flag = str(sp, "flag") as "" | "kitchen" | "weight", sort = str(sp, "sort", "-id");
  const params = { search: q, status, flag: flag || undefined, sort };
  const link = linker("/products", { q, status, flag, sort }, { status: "active", sort: "-id" });
  return (
    <div>
      <PageHeader title="Products" tabs={<ProductTabs current="/products" />} actions={<>
        {can(session, "product.edit_prices") && <LinkButton href="/inventory/prices" variant="secondary">Price update</LinkButton>}
        {can(session, "product.print_labels") && <LinkButton href="/products/labels" variant="secondary">Labels</LinkButton>}
        {can(session, "product.import") && can(session, "product.create") && <LinkButton href="/products/import" variant="secondary">Import</LinkButton>}
        {can(session, "product.create") && <LinkButton href="/products/new" variant="primary" hotkey="F2" data-hotkey="new">New product</LinkButton>}</>} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search name, SKU, HS code…" className="w-80" hidden={{ status: status !== "active" ? status : undefined, flag: flag || undefined }} /><Button type="submit" variant="secondary">Find</Button>{q && <LinkButton href={link({ q: "" })} variant="ghost">Clear</LinkButton>}</form>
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
