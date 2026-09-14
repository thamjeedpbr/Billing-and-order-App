import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { batchReport, inventoryOptions } from "@/lib/services/inventory";
import { Badge, Button, EmptyState, PageHeader, SearchBox, Segmented, Select, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";

const daysUntil = (d: string) => Math.ceil((new Date(d).getTime() - new Date().getTime()) / 86400000);

export default async function BatchesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("stock.batches.view");
  const sp = await searchParams; const o = await inventoryOptions(session);
  const q = typeof sp.q === "string" ? sp.q : ""; const loc = typeof sp.loc === "string" && sp.loc ? Number(sp.loc) : null;
  const exp = typeof sp.exp === "string" ? sp.exp : "all";
  const rows = await batchReport(session, { search: q, locationId: loc, expiringDays: exp === "expired" ? 0 : exp === "7" ? 7 : exp === "30" ? 30 : null });
  const showCost = can(session, "product.view_purchase_price");
  const link = (x: Record<string, string | undefined>) => { const u = new URLSearchParams(); Object.entries({ q, loc: loc ? String(loc) : "", exp, ...x }).forEach(([k, v]) => { if (v && v !== "all") u.set(k, v); }); const qs = u.toString(); return qs ? `/inventory/batches?${qs}` : "/inventory/batches"; };
  return (
    <div>
      <PageHeader title="Batches & expiry" subtitle={`${rows.length} batches with stock`} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Product, SKU or batch no." className="w-72" hidden={{ loc: loc ? String(loc) : undefined, exp: exp !== "all" ? exp : undefined }} /><Select name="loc" defaultValue={loc ?? ""} className="!w-44"><option value="">All locations</option>{o.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select><Button type="submit" variant="secondary">Find</Button></form>
        <span className="ml-auto" />
        <Segmented value={exp} href={(v) => link({ exp: v })} options={[{ value: "all", label: "All" }, { value: "30", label: "≤ 30 days", tone: "blue" }, { value: "7", label: "≤ 7 days", tone: "amber" }, { value: "expired", label: "Expired", tone: "red" }]} />
      </Toolbar>
      {rows.length === 0 ? <EmptyState title="No batches" hint="Batches are created when stock is received with a batch number or expiry date." /> : (
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th>Product</th><th>Batch</th><th>Location</th><th>Received</th><th>Source</th><th>Mfg</th><th>Expiry</th><th className="num">Days left</th><th className="num">In</th><th className="num">Remaining</th>{showCost && <><th className="num">Unit cost</th><th className="num">Value</th></>}</tr></thead>
            <tbody>{rows.map((r) => { const days = r.l.expiryDate ? daysUntil(r.l.expiryDate) : null; return (
              <tr key={r.l.id}>
                <td><Link href={`/inventory/history?variation=${r.l.variationId}&loc=${r.l.locationId}`} className="font-medium text-brand hover:underline">{r.name}</Link>{r.variation !== "DEFAULT" && ` · ${r.variation}`}<div className="font-mono text-[11px] text-ink-soft">{r.sku}</div></td>
                <td className="font-mono font-semibold">{r.l.lotNumber ?? <span className="text-ink-soft">—</span>}</td><td>{r.location}</td>
                <td className="tabular-nums">{new Date(r.l.receivedAt).toLocaleDateString("en-IN")}</td><td className="font-mono text-[12px]">{r.docNo ?? r.docType ?? "—"}</td>
                <td className="tabular-nums">{r.l.mfgDate ? new Date(r.l.mfgDate).toLocaleDateString("en-IN") : "—"}</td><td className="tabular-nums">{r.l.expiryDate ? new Date(r.l.expiryDate).toLocaleDateString("en-IN") : "—"}</td>
                <td className="num">{days == null ? "—" : days < 0 ? <Badge tone="red">expired</Badge> : days <= 7 ? <Badge tone="amber">{days}d</Badge> : `${days}d`}</td>
                <td className="num text-ink-soft">{Number(r.l.qtyIn)}</td><td className="num font-semibold">{Number(r.l.qtyRemaining)} {r.unit}</td>
                {showCost && <><td className="num">{fmt(r.l.unitCost, o.sym)}</td><td className="num">{fmt(Number(r.l.qtyRemaining) * Number(r.l.unitCost), o.sym)}</td></>}
              </tr>); })}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
