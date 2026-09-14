import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { stockReport, inventoryOptions } from "@/lib/services/inventory";
import { Badge, Button, EmptyState, LinkButton, PageHeader, Pager, SearchBox, Segmented, Select, Stat, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";

const daysUntil = (d: string) => Math.ceil((new Date(d).getTime() - new Date().getTime()) / 86400000);

export default async function StockPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("stock.view");
  const sp = await searchParams; const o = await inventoryOptions(session);
  const q = typeof sp.q === "string" ? sp.q : ""; const page = Number(sp.page ?? 1) || 1;
  const filter = (typeof sp.filter === "string" ? sp.filter : "all") as "all" | "low" | "out" | "instock";
  const loc = typeof sp.loc === "string" && sp.loc ? Number(sp.loc) : null;
  const r = await stockReport(session, { search: q, filter, locationId: loc, page });
  const sym = o.sym; const showValue = can(session, "stock.opening.view_value") || can(session, "product.view_purchase_price");
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
  const link = (x: Record<string, string | number | undefined>) => { const u = new URLSearchParams(); Object.entries({ q, filter, loc: loc ?? "", page: 1, ...x }).forEach(([k, v]) => { if (v && v !== "" && v !== "all" && !(k === "page" && v === 1)) u.set(k, String(v)); }); const qs = u.toString(); return qs ? `/inventory/stock?${qs}` : "/inventory/stock"; };
  return (
    <div>
      <PageHeader title="Stock" subtitle={`${r.total} item-locations`} actions={<>
        {can(session, "stock.batches.view") && <LinkButton href="/inventory/batches">Batches & expiry</LinkButton>}
        {can(session, "stock.opening.create") && <LinkButton href="/inventory/opening-stock">Opening stock</LinkButton>}
        {can(session, "stock.transfer.create") && <LinkButton href="/inventory/transfers/new">Transfer</LinkButton>}
        {can(session, "stock.adjust.create") && <LinkButton href="/inventory/adjustments/new" variant="primary" hotkey="F2" data-hotkey="new">Adjust stock</LinkButton>}</>} />
      <div className="mb-3 grid grid-cols-3 gap-3"><Stat label="Units on hand" value={Number(r.totals.qty).toLocaleString("en-IN")} />{showValue && <Stat label="Stock value (cost)" value={fmt(r.totals.value, sym)} tone="blue" />}<Stat label="Stock value (sale)" value={fmt(r.totals.sale, sym)} tone="green" hint={showValue ? `potential margin ${fmt(Number(r.totals.sale) - Number(r.totals.value), sym)}` : undefined} /></div>
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search product or SKU…" className="w-72" hidden={{ filter: filter !== "all" ? filter : undefined, loc: loc ? String(loc) : undefined }} /><Button type="submit" variant="secondary">Find</Button></form>
        <form className="flex gap-1.5"><Select name="loc" defaultValue={loc ?? ""} className="!w-48"><option value="">All locations</option>{o.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select><input type="hidden" name="q" value={q} />{filter !== "all" && <input type="hidden" name="filter" value={filter} />}<Button type="submit" variant="secondary">Go</Button></form>
        <span className="ml-auto" />
        <Segmented value={filter} href={(v) => link({ filter: v })} options={[{ value: "all", label: "All" }, { value: "instock", label: "In stock", tone: "green" }, { value: "low", label: "Low", tone: "amber" }, { value: "out", label: "Out", tone: "red" }]} />
      </Toolbar>
      {r.rows.length === 0 ? <EmptyState title="No stock records" hint="Stock appears after a purchase receipt, opening stock or adjustment-in." /> : (
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th>Product</th><th>SKU</th><th>Location</th><th className="num">On hand</th><th className="num">Reserved</th><th className="num">Alert</th>{showValue && <><th className="num">Avg cost</th><th className="num">Value (cost)</th></>}<th className="num">Value (sale)</th><th>Nearest expiry</th><th className="w-36" /></tr></thead>
            <tbody>{r.rows.map((x) => { const qty = Number(x.qty); const low = x.alertQty != null && qty > 0 && qty <= Number(x.alertQty); const avg = Number(x.layerQty) > 0 ? Number(x.costValue) / Number(x.layerQty) : 0; const exp = x.nearestExpiry ? daysUntil(x.nearestExpiry) : null; return (
              <tr key={`${x.variationId}-${x.locationId}`} data-href={`/inventory/history?variation=${x.variationId}&loc=${x.locationId}`}>
                <td><Link href={`/products/${x.productId}`} className="font-medium text-brand hover:underline">{x.name}</Link>{x.variation !== "DEFAULT" && <span className="text-ink-soft"> · {x.variation}</span>}{x.category && <div className="text-[11px] text-ink-soft">{x.category}</div>}</td>
                <td className="font-mono text-[12px]">{x.sku}</td><td>{x.location}</td>
                <td className={`num font-semibold ${qty <= 0 ? "text-red-700" : low ? "text-amber-700" : ""}`}>{qty.toLocaleString("en-IN")} {x.unit}{qty <= 0 && <> <Badge tone="red">out</Badge></>}{low && <> <Badge tone="amber">low</Badge></>}</td>
                <td className="num text-ink-soft">{Number(x.reserved) || "—"}</td><td className="num text-ink-soft">{x.alertQty ? Number(x.alertQty) : "—"}</td>
                {showValue && <><td className="num">{avg ? fmt(avg, sym) : "—"}</td><td className="num">{fmt(x.costValue, sym)}</td></>}
                <td className="num">{fmt(qty * Number(x.sellPriceInc), sym)}</td>
                <td className={`tabular-nums ${exp != null && exp <= 3 ? "text-red-700" : exp != null && exp <= 15 ? "text-amber-700" : "text-ink-soft"}`}>{x.nearestExpiry ? `${new Date(x.nearestExpiry).toLocaleDateString("en-IN")} (${exp}d)` : "—"}</td>
                <td className="!py-0.5 text-right whitespace-nowrap"><Link href={`/inventory/history?variation=${x.variationId}&loc=${x.locationId}`} className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel">History</Link>{can(session, "stock.adjust.create") && <Link href={`/inventory/adjustments/new?variation=${x.variationId}&loc=${x.locationId}`} className="rounded px-2 py-1 text-[12px] font-semibold text-ink-soft hover:bg-sel">Adjust</Link>}</td>
              </tr>); })}</tbody>
          </table>
          <Pager page={r.page} pages={pages} href={(p) => link({ page: p })} />
        </div>
      )}
    </div>
  );
}
