import { Suspense } from "react";
import { can, type Session } from "@/lib/auth/session";
import { Alert, Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, Select, SidePanel, TableSkeleton, Toolbar } from "@/components/ui";
import { getProductListing, listProductListings, productListingCounts, storePickLists, type ProductListingQuery } from "@/lib/services/store";
import { linker, num, str, type SPRec } from "@/lib/list-params";
import { AddProductsButton, ProductListingForm, ProductListingsTable } from "@/components/store/ProductListings";
import { productListingsPage } from "../actions";
import { storeGate } from "../gate";

export const dynamic = "force-dynamic";
const SHOW = ["all", "visible", "hidden", "offers", "featured", "out"] as const;
type Show = (typeof SHOW)[number];

/** docs/27 — Online products (mock-up screens 2–3): what the shop front lists; `?open=<id>` opens one in the side panel. */
export default async function OnlineProductsPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const g = await storeGate("Online products", "ecommerce.view");
  if (!g.ok) return g.block;
  const { session } = g;
  const sp = await searchParams;
  const q = str(sp, "q"), cat = num(sp, "cat"), open = num(sp, "open");
  const show: Show = (SHOW as readonly string[]).includes(str(sp, "show")) ? (str(sp, "show") as Show) : "all";
  const link = linker("/store/products", { q, cat, show }, { show: "all" });
  const manage = can(session, "ecommerce.catalog");
  const { categories } = await storePickLists(session);
  const query: ProductListingQuery = { search: q, category: cat, show, pageSize: 50 };
  const closeHref = link();
  const openHref = link({ open: "__ID__" });

  return (
    <div>
      <PageHeader title="Online products" subtitle="What your website or app lists. Prices and stock come from Products."
        actions={manage ? <AddProductsButton categories={categories} /> : undefined} />
      <Suspense key={JSON.stringify(query)} fallback={<><div className="mb-2 h-[38px] rounded-md bg-line-soft/60" /><TableSkeleton cols={7} /></>}>
        <Body session={session} query={query} show={show} q={q} cat={cat} categories={categories} link={link} manage={manage} openHref={openHref} openId={open} />
      </Suspense>
      {open && <Panel session={session} id={open} closeHref={closeHref} manage={manage} />}
    </div>
  );
}

async function Body({ session, query, show, q, cat, categories, link, manage, openHref, openId }: {
  session: Session; query: ProductListingQuery; show: Show; q: string; cat: number | null; categories: Array<{ id: number; name: string; parentId: number | null }>;
  link: (p?: Record<string, string | number | null | undefined>) => string; manage: boolean; openHref: string; openId: number | null;
}) {
  const [list, n] = await Promise.all([listProductListings(session, { ...query, page: 1 }), productListingCounts(session)]);
  const parent = (id: number | null) => categories.find((c) => c.id === id)?.name;
  return (<>
    <Toolbar>
      <form className="flex flex-wrap gap-1.5">
        <SearchBox defaultValue={q} placeholder="Search online products…" className="w-64" hidden={{ show: show !== "all" ? show : undefined }} />
        <Select name="cat" defaultValue={cat ?? ""} className="!w-48"><option value="">All categories</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.parentId ? `${parent(c.parentId)} › ` : ""}{c.name}</option>)}</Select>
        <Button type="submit" variant="secondary">Find</Button>
        {(q || cat) && <LinkButton href={link({ q: null, cat: null })} variant="ghost">Clear</LinkButton>}
      </form>
      <span className="ml-auto" />
      <Segmented value={show} href={(v) => link({ show: v })} options={[
        { value: "all", label: `All ${n.all}` }, { value: "visible", label: `Shown ${n.visible}` }, { value: "hidden", label: `Hidden ${n.hidden}` },
        { value: "offers", label: `On offer ${n.offers}` }, { value: "featured", label: `Featured ${n.featured}` }, { value: "out", label: `Out of stock ${n.out}`, tone: "red" },
      ]} />
    </Toolbar>
    <ProductListingsTable initial={list} loadMore={productListingsPage.bind(null, query)} sym={session.business!.currencySymbol} canManage={manage} openHref={openHref} openId={openId}
      empty={<EmptyState title={n.all ? "Nothing matches" : "No products online yet"} hint={n.all ? undefined : "Add the products your website or app should sell. Their prices and stock come from Products."}
        action={!n.all && manage ? <AddProductsButton categories={categories} /> : undefined} />} />
  </>);
}

async function Panel({ session, id, closeHref, manage }: { session: Session; id: number; closeHref: string; manage: boolean }) {
  const d = await getProductListing(session, id);
  if (!d) return <SidePanel title="Online product" closeHref={closeHref}><Alert tone="error">That product isn&apos;t in the online store any more.</Alert></SidePanel>;
  const sym = session.business!.currencySymbol;
  const price = d.variations.length > 1 ? `${d.variations.length} sizes` : d.variations[0] ? `price ${sym}${Number(d.variations[0].price).toLocaleString("en-IN")} (from the product)` : "no price to sell at";
  return (
    <SidePanel title={d.listing.title || d.product?.name || "Online product"} subtitle={`${d.product?.name ?? ""} · ${price}`} closeHref={closeHref}>
      <ProductListingForm key={d.listing.id} d={d} sym={sym} canManage={manage} closeHref={closeHref} />
    </SidePanel>
  );
}
