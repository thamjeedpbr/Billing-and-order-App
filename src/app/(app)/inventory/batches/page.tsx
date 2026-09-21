import { requirePermission, can } from "@/lib/auth/session";
import { batchReport, inventoryOptions } from "@/lib/services/inventory";
import { Button, EmptyState, PageHeader, SearchBox, Segmented, Select, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { BatchesTable } from "@/components/tables/BatchesTable";
import { batchesPage } from "@/lib/services/list-actions";
import { PAGE_SIZE } from "@/lib/list-params";

export default async function BatchesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("stock.batches.view");
  const sp = await searchParams; const o = await inventoryOptions(session);
  const q = typeof sp.q === "string" ? sp.q : ""; const loc = typeof sp.loc === "string" && sp.loc ? Number(sp.loc) : null;
  const exp = typeof sp.exp === "string" ? sp.exp : "all";
  const params = { search: q, locationId: loc, expiringDays: exp === "expired" ? 0 : exp === "7" ? 7 : exp === "30" ? 30 : null };
  const list = await batchReport(session, { ...params, page: 1, pageSize: PAGE_SIZE });
  const showCost = can(session, "product.view_purchase_price");
  const link = (x: Record<string, string | undefined>) => { const u = new URLSearchParams(); Object.entries({ q, loc: loc ? String(loc) : "", exp, ...x }).forEach(([k, v]) => { if (v && v !== "all") u.set(k, v); }); const qs = u.toString(); return qs ? `/inventory/batches?${qs}` : "/inventory/batches"; };
  return (
    <div>
      <PageHeader title="Batches & expiry" subtitle={`${list.total} batch${list.total === 1 ? "" : "es"} with stock`} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Product, SKU or batch no." className="w-72" hidden={{ loc: loc ? String(loc) : undefined, exp: exp !== "all" ? exp : undefined }} /><Select name="loc" defaultValue={loc ?? ""} className="!w-44"><option value="">All locations</option>{o.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select><Button type="submit" variant="secondary">Find</Button></form>
        <span className="ml-auto" />
        <Segmented value={exp} href={(v) => link({ exp: v })} options={[{ value: "all", label: "All" }, { value: "30", label: "≤ 30 days", tone: "blue" }, { value: "7", label: "≤ 7 days", tone: "amber" }, { value: "expired", label: "Expired", tone: "red" }]} />
      </Toolbar>
      <BatchesTable initial={list} loadMore={batchesPage.bind(null, params)} sym={o.sym} showCost={showCost} today={new Intl.DateTimeFormat("en-CA", { timeZone: session.business!.timeZone ?? "Asia/Kolkata" }).format(new Date())}
        empty={<EmptyState title={q || loc || exp !== "all" ? "No matching batches" : "No batches"} hint="Batches are created when stock is received with a batch number or expiry date." />} />
    </div>
  );
}
