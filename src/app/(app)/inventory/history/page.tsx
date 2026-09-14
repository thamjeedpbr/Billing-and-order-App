import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { requirePermission } from "@/lib/auth/session";
import { getDb, schema as s } from "@/lib/db/client";
import { stockHistory, inventoryOptions } from "@/lib/services/inventory";
import { Badge, RecordHeader, Select, Button } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";

const DOC_HREF: Record<string, (id: number) => string> = { purchase: (id) => `/purchases/${id}`, stock_adjustment: (id) => `/inventory/adjustments/${id}`, opening_stock: (id) => `/inventory/adjustments/${id}`, stock_transfer: (id) => `/inventory/transfers/${id}` };
const TYPE_TONE: Record<string, "green" | "red" | "blue" | "amber" | "neutral"> = { purchase: "green", opening: "green", adjustment_in: "green", transfer_in: "green", sale_return: "green", sale: "red", adjustment_out: "red", transfer_out: "amber", purchase_return: "red" };

export default async function HistoryPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("stock.history");
  const sp = await searchParams; const variationId = Number(sp.variation); const loc = typeof sp.loc === "string" && sp.loc ? Number(sp.loc) : null;
  if (!variationId) notFound();
  const db = await getDb();
  const v = (await db.select({ id: s.variations.id, name: s.variations.name, sku: s.variations.sku, productId: s.products.id, productName: s.products.name, unit: s.units.shortName }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).leftJoin(s.units, eq(s.units.id, s.products.unitId)).where(eq(s.variations.id, variationId)))[0];
  if (!v) notFound();
  const o = await inventoryOptions(session);
  const rows = await stockHistory(session, { variationId, locationId: loc });
  return (
    <div>
      <RecordHeader backHref="/inventory/stock" title={`${v.productName}${v.name !== "DEFAULT" ? ` · ${v.name}` : ""}`} code={v.sku} meta={<>stock history{loc ? ` · ${o.allLocations.find((l) => l.id === loc)?.name}` : " · all locations"}</>}
        actions={<form className="flex gap-1.5"><input type="hidden" name="variation" value={variationId} /><Select name="loc" defaultValue={loc ?? ""} className="!w-48"><option value="">All locations</option>{o.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select><Button type="submit" variant="secondary">Go</Button><Link href={`/products/${v.productId}`} className="ml-2 self-center text-[12.5px] text-brand hover:underline">Open product</Link></form>} />
      <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
        <table className="dt">
          <thead><tr><th>When</th><th>Type</th><th>Document</th><th>Location</th><th>Batch</th><th className="num">In</th><th className="num">Out</th><th className="num">Unit cost</th><th className="num">Balance</th><th>By</th></tr></thead>
          <tbody>{rows.length === 0 && <tr><td colSpan={10} className="py-8 text-center text-ink-soft">No movements yet.</td></tr>}
            {rows.map((r) => { const q = Number(r.m.quantity); const href = r.docType && r.m.documentId ? DOC_HREF[r.docType]?.(r.m.documentId) : null; return (
              <tr key={r.m.id}>
                <td className="tabular-nums">{new Date(r.m.movedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</td>
                <td><Badge tone={TYPE_TONE[r.m.type] ?? "neutral"}>{r.m.type.replace("_", " ")}</Badge></td>
                <td>{href ? <Link href={href} className="font-mono text-brand hover:underline">{r.docNo}</Link> : <span className="font-mono">{r.docNo ?? "—"}</span>}</td>
                <td>{r.location}</td><td className="font-mono text-[12px]">{r.lot ?? "—"}</td>
                <td className="num text-green-700">{q > 0 ? q.toLocaleString("en-IN") : ""}</td><td className="num text-red-700">{q < 0 ? (-q).toLocaleString("en-IN") : ""}</td>
                <td className="num text-ink-soft">{r.m.unitCost ? fmt(r.m.unitCost, o.sym) : "—"}</td>
                <td className="num font-semibold">{Number(r.balance).toLocaleString("en-IN")} {v.unit}</td><td className="text-ink-soft">{r.by}</td>
              </tr>); })}</tbody>
        </table>
      </div>
    </div>
  );
}
