import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { requirePermission } from "@/lib/auth/session";
import { getDb, schema as s } from "@/lib/db/client";
import { stockHistory, inventoryOptions } from "@/lib/services/inventory";
import { RecordHeader, Select, Button } from "@/components/ui";
import { itemName } from "@/lib/format";
import { StockHistoryTable } from "@/components/tables/StockHistoryTable";
import { stockHistoryPage } from "@/lib/services/list-actions";
import { PAGE_SIZE } from "@/lib/list-params";
import type { SP } from "@/components/crud/SimpleCrudPage";


export default async function HistoryPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("stock.history");
  const sp = await searchParams; const variationId = Number(sp.variation); const loc = typeof sp.loc === "string" && sp.loc ? Number(sp.loc) : null;
  if (!variationId) notFound();
  const db = await getDb();
  const v = (await db.select({ id: s.variations.id, name: s.variations.name, baseVariationId: s.variations.baseVariationId, ownStock: s.variations.ownStock, sku: s.variations.sku, productId: s.products.id, productName: s.products.name, unit: s.units.shortName }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).leftJoin(s.units, eq(s.units.id, s.products.unitId)).where(and(eq(s.variations.id, variationId), eq(s.variations.businessId, session.business!.id))))[0];
  if (!v) notFound();
  // a variant selling from the main item's stock has no history of its own
  if (v.baseVariationId && !v.ownStock) redirect(`/inventory/history?variation=${v.baseVariationId}${loc ? `&loc=${loc}` : ""}`);
  const o = await inventoryOptions(session);
  const params = { variationId, locationId: loc };
  const list = await stockHistory(session, { ...params, page: 1, pageSize: PAGE_SIZE });
  return (
    <div>
      <RecordHeader backHref="/inventory/stock" title={itemName(v.productName, v.name)} code={v.sku} meta={<>stock history{loc ? ` · ${o.allLocations.find((l) => l.id === loc)?.name}` : " · all locations"}</>}
        actions={<form className="flex gap-1.5"><input type="hidden" name="variation" value={variationId} /><Select name="loc" defaultValue={loc ?? ""} className="!w-48"><option value="">All locations</option>{o.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select><Button type="submit" variant="secondary">Go</Button><Link href={`/products/${v.productId}`} className="ml-2 self-center text-[12.5px] text-brand hover:underline">Open product</Link></form>} />
      <StockHistoryTable initial={list} loadMore={stockHistoryPage.bind(null, params)} unit={v.unit ?? ""} sym={o.sym} />
    </div>
  );
}
