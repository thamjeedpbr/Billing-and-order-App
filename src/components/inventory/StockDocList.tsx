import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listStockDocs } from "@/lib/services/inventory";
import { stockDocsPage } from "@/lib/services/list-actions";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, TableSkeleton, Toolbar } from "@/components/ui";
import { StockDocTable } from "@/components/tables/StockDocTable";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str } from "@/lib/list-params";

export async function StockDocList({ type, searchParams }: { type: "stock_adjustment" | "stock_transfer"; searchParams: SP }) {
  const isAdj = type === "stock_adjustment";
  const session = await requirePermission(isAdj ? "stock.adjust.view" : "stock.transfer.view");
  const sp = await searchParams; const q = str(sp, "q"), status = str(sp, "status", "all");
  const params = { status, search: q };
  const base = isAdj ? "/inventory/adjustments" : "/inventory/transfers";
  const link = linker(base, { q, status }, { status: "all" });
  return (
    <div>
      <PageHeader title={isAdj ? "Stock adjustments" : "Stock transfers"} actions={<><LinkButton href="/inventory/stock">Stock</LinkButton>{can(session, isAdj ? "stock.adjust.create" : "stock.transfer.create") && <LinkButton href={`${base}/new`} variant="primary" hotkey="F2" data-hotkey="new">{isAdj ? "New adjustment" : "New transfer"}</LinkButton>}</>} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search no. or reference…" className="w-72" hidden={{ status: status !== "all" ? status : undefined }} /><Button type="submit" variant="secondary">Find</Button></form>
        <span className="ml-auto" />
        <Segmented value={status} href={(v) => link({ status: v })} options={isAdj ? [{ value: "all", label: "All" }, { value: "final", label: "Posted", tone: "green" }, { value: "cancelled", label: "Cancelled", tone: "red" }] : [{ value: "all", label: "All" }, { value: "draft", label: "Draft" }, { value: "in_transit", label: "In transit", tone: "blue" }, { value: "received", label: "Received", tone: "green" }, { value: "cancelled", label: "Cancelled", tone: "red" }]} />
      </Toolbar>
      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={5} />}><Grid session={session} type={type} params={params} isAdj={isAdj} base={base} /></Suspense>
    </div>
  );
}
async function Grid({ session, type, params, isAdj, base }: { session: Session; type: "stock_adjustment" | "stock_transfer"; params: { status: string; search: string }; isAdj: boolean; base: string }) {
  const list = await listStockDocs(session, type, { ...params, page: 1 });
  return <StockDocTable initial={list} loadMore={stockDocsPage.bind(null, type, params)} isAdj={isAdj} base={base} sym={session.business!.currencySymbol} showValue={can(session, "product.view_purchase_price") || can(session, "stock.opening.view_value")} empty={<EmptyState title={isAdj ? "No adjustments yet" : "No transfers yet"} />} />;
}
