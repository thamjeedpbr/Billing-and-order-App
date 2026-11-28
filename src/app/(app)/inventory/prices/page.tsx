import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { listPriceRows, priceFilterOptions, type PriceListQuery } from "@/lib/services/price-update";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, Select, TableSkeleton, Toolbar } from "@/components/ui";
import { PriceEditProvider, PriceFileButton } from "@/components/products/PriceUpdate";
import { PriceGrid } from "@/components/products/PriceGrid";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, num, str, PAGE_SIZE } from "@/lib/list-params";
import { priceRowsPage } from "./actions";

/** Inventory › Price update (modules/pricing.md §Price update): every price in one editable grid, plus the Excel round trip. */
export default async function PriceUpdatePage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("product.edit_prices");
  const sp = await searchParams;
  const q = str(sp, "q"), cat = num(sp, "cat"), brand = num(sp, "brand"), status = str(sp, "status", "active") as "active" | "inactive" | "all", sort = str(sp, "sort", "name");
  const params: PriceListQuery = { search: q, categoryId: cat, brandId: brand, status, sort };
  const link = linker("/inventory/prices", { q, cat, brand, status, sort }, { status: "active", sort: "name" });
  const db = await getDb();
  const o = await priceFilterOptions(db as never, session);
  const canPurchase = can(session, "product.view_purchase_price");
  return (
    <PriceEditProvider sym={session.business!.currencySymbol}>
      <PageHeader title="Price update" subtitle="Edit prices right in the grid, or update them with Excel." actions={<>
        <LinkButton href="/products" variant="secondary">Products</LinkButton>
        <PriceFileButton query={params} groups={o.groups} canPurchase={canPurchase} /></>} />
      <Toolbar>
        {/* keyed: the fields are uncontrolled, so a new URL (Clear, a sort) must remount them to show its filters */}
        <form key={`${q}|${cat ?? ""}|${brand ?? ""}`} className="flex flex-wrap gap-1.5">
          <SearchBox defaultValue={q} placeholder="Search name, SKU, barcode…" className="w-72" hidden={{ status: status !== "active" ? status : undefined, sort: sort !== "name" ? sort : undefined }} />
          <Select name="cat" defaultValue={cat ?? ""} className="!w-44" aria-label="Category"><option value="">All categories</option>{o.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
          <Select name="brand" defaultValue={brand ?? ""} className="!w-40" aria-label="Brand"><option value="">All brands</option>{o.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
          <Button type="submit" variant="secondary">Find</Button>
          {(q || cat || brand) && <LinkButton href={link({ q: "", cat: "", brand: "" })} variant="ghost">Clear</LinkButton>}
        </form>
        <span className="ml-auto" />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "active", label: "Active", tone: "green" }, { value: "inactive", label: "Inactive", tone: "red" }, { value: "all", label: "All" }]} />
      </Toolbar>
      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={4 + o.groups.length} />}>
        <Grid session={session} params={params} groups={o.groups} canPurchase={canPurchase} sortLink={link({ sort: "__SORT__" })} />
      </Suspense>
    </PriceEditProvider>
  );
}

async function Grid({ session, params, groups, canPurchase, sortLink }: { session: Session; params: PriceListQuery; groups: Array<{ id: number; name: string }>; canPurchase: boolean; sortLink: string }) {
  const db = await getDb();
  const list = await listPriceRows(db as never, session, { ...params, page: 1, pageSize: PAGE_SIZE });
  return <PriceGrid initial={list} loadMore={priceRowsPage.bind(null, params)} groups={groups} canPurchase={canPurchase} sort={params.sort ?? "name"} sortLink={sortLink}
    empty={<EmptyState title={params.search || params.categoryId || params.brandId ? "No matches" : "No products yet"} hint="Products and their variations show here with every price." />} />;
}
