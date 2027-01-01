import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { stockReport, inventoryOptions } from "@/lib/services/inventory";
import { stockPage } from "@/lib/services/list-actions";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, Select, Stat, StatsSkeleton, TableSkeleton, Toolbar } from "@/components/ui";
import { StockTable } from "@/components/tables/StockTable";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { linker, str, num, PAGE_SIZE } from "@/lib/list-params";
import { qty } from "@/lib/format";

export default async function StockPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("stock.view");
  const sp = await searchParams;
  const q = str(sp, "q"), filter = str(sp, "filter", "all") as "all" | "low" | "out" | "instock", loc = num(sp, "loc");
  const params = { search: q, filter, locationId: loc };
  const link = linker("/inventory/stock", { q, filter, loc }, { filter: "all" });
  return (
    <div>
      <PageHeader title="Stock" actions={<>
        {can(session, "product.edit_prices") && <LinkButton href="/inventory/prices">Price update</LinkButton>}
        {can(session, "stock.batches.view") && <LinkButton href="/inventory/batches">Batches & expiry</LinkButton>}
        {can(session, "stock.opening.create") && <LinkButton href="/inventory/opening-stock">Opening stock</LinkButton>}
        {can(session, "stock.transfer.create") && <LinkButton href="/inventory/transfers/new">Transfer</LinkButton>}
        {can(session, "stock.adjust.create") && <LinkButton href="/inventory/adjustments/new" variant="primary" hotkey="F2" data-hotkey="new">Adjust stock</LinkButton>}</>} />
      <Suspense key={JSON.stringify(params)} fallback={<><StatsSkeleton /><div className="mb-2 h-[38px] rounded-md bg-line-soft/60" /><TableSkeleton cols={6} /></>}>
        <Body session={session} params={params} q={q} filter={filter} loc={loc} link={link} />
      </Suspense>
    </div>
  );
}
async function Body({ session, params, q, filter, loc, link }: { session: Session; params: Parameters<typeof stockReport>[1]; q: string; filter: string; loc: number | null; link: (p: Record<string, string | number | null | undefined>) => string }) {
  const [o, r] = await Promise.all([inventoryOptions(session), stockReport(session, { ...params, page: 1, pageSize: PAGE_SIZE })]);
  const sym = o.sym; const showValue = can(session, "stock.opening.view_value") || can(session, "product.view_purchase_price");
  return (<>
    <div className="stat-strip mb-3 grid grid-cols-3 gap-3"><Stat label="Units on hand" value={qty(r.totals.qty)} />{showValue && <Stat label="Stock value (cost)" value={fmt(r.totals.value, sym)} tone="blue" />}<Stat label="Stock value (sale)" value={fmt(r.totals.sale, sym)} tone="green" hint={showValue ? `potential margin ${fmt(Number(r.totals.sale) - Number(r.totals.value), sym)}` : undefined} /></div>
    <Toolbar>
      <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search product, SKU or barcode…" className="w-72" hidden={{ filter: filter !== "all" ? filter : undefined }} /><Select name="loc" defaultValue={loc ?? ""} className="!w-48"><option value="">All locations</option>{o.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select><Button type="submit" variant="secondary">Find</Button>{(q || loc) && <LinkButton href={link({ q: "", loc: "" })} variant="ghost">Clear</LinkButton>}</form>
      <span className="ml-auto" />
      <Segmented value={filter} href={(v) => link({ filter: v })} options={[{ value: "all", label: "All" }, { value: "instock", label: "In stock", tone: "green" }, { value: "low", label: "Low", tone: "amber" }, { value: "out", label: "Out", tone: "red" }]} />
    </Toolbar>
    <StockTable initial={r} loadMore={stockPage.bind(null, params)} sym={sym} showValue={showValue} canAdjust={can(session, "stock.adjust.create")} canHistory={can(session, "stock.history")} empty={<EmptyState title="No stock records" hint="Stock appears after a purchase receipt, opening stock or adjustment-in." />} />
  </>);
}
