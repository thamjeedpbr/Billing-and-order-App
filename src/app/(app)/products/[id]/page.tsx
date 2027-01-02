import { notFound } from "next/navigation";
import { taxWords } from "@/lib/tax-system";
import { requirePermission, can } from "@/lib/auth/session";
import { getProduct, productFormOptions } from "@/lib/services/products";
import { Badge, Card, Keyed, KeyLine, LinkButton, RecordHeader } from "@/components/ui";
import { ProductSalesPanel } from "@/components/products/ProductSalesPanel";
import { ProductSerials } from "@/components/products/ProductSerials";
import { SaleProfitCard } from "@/components/products/SaleProfitCard";
import { ProductProductionPanel } from "@/components/products/ProductProductionPanel";
import { num2, fmtDateTime } from "@/lib/format";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { eq, sql } from "drizzle-orm";
import { myLocationsSql } from "@/lib/auth/locations";

export default async function ProductDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("product.view");
  const p = await getProduct(session, Number(id));
  if (!p) notFound();
  const opts = await productFormOptions(session);
  const sym = session.business!.currencySymbol;
  const m = (v: string | number | null | undefined) => (v == null || v === "" ? "—" : `${sym}${num2(v)}`);
  const showCost = can(session, "product.view_purchase_price");
  const unit = opts.units.find((u) => u.id === p.unitId)?.shortName ?? "";
  const db = await getDb();
  // stock per variation × location (level, what the batches hold, last movement)
  const levels = p.manageStock ? await db.execute<{ variation_id: number; variation: string; location_id: number; location: string; qty: string; layers: string; last_at: string | null; last_type: string | null }>(sql`
    select v.id as variation_id, v.name as variation, l.id as location_id, l.name as location, coalesce(sl.qty_on_hand, 0) as qty,
           coalesce((select sum(qty_remaining) from stock_layers where variation_id = v.id and location_id = l.id), 0) as layers,
           (select moved_at::text from stock_movements m where m.variation_id = v.id and m.location_id = l.id order by moved_at desc, id desc limit 1) as last_at,
           (select type from stock_movements m where m.variation_id = v.id and m.location_id = l.id order by moved_at desc, id desc limit 1) as last_type
    from variations v cross join locations l left join stock_levels sl on sl.variation_id = v.id and sl.location_id = l.id
    where v.product_id = ${p.id} and v.deleted_at is null and (v.base_variation_id is null or v.own_stock) and l.business_id = ${session.business!.id} and l.deleted_at is null and ${myLocationsSql(session, "l.id")}
      and (sl.variation_id is not null or exists (select 1 from stock_movements m where m.variation_id = v.id and m.location_id = l.id))
    order by v.id, l.name`) : [];
  const stockVar = p.stockFromVariationId ?? p.variations[0]?.id ?? null;
  const source = p.stockFromVariationId ? (await db.select({ name: s.products.name, productId: s.products.id }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).where(eq(s.variations.id, p.stockFromVariationId)))[0] ?? null : null;
  const canEdit = can(session, "product.update"), canHistory = !!stockVar && can(session, "stock.history"), canLabel = can(session, "product.print_labels"), canRecipe = can(session, "manufacturing.recipe.view"), canAdjust = !!stockVar && p.manageStock && can(session, "stock.adjust.create");
  return (
    <div>
      <RecordHeader backHref="/products" title={p.name} code={p.sku ?? undefined} meta={<>{p.nameAr && <span dir="rtl" lang="ar">{p.nameAr} · </span>}{opts.units.find((u) => u.id === p.unitId)?.shortName ?? ""}{p.type === "variable" ? " · variable" : ""}</>}
        pills={<>{p.requiresProcessing && <Badge tone="amber">{p.processingType}</Badge>}{p.soldByWeight && <Badge tone="blue">by weight</Badge>}{p.isActive ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge>}</>}
        actions={<>{canEdit && <Keyed k="E" label="edit"><LinkButton href={`/products/${p.id}/edit`} variant="primary" hotkey="F2" data-hotkey="new">Edit</LinkButton></Keyed>}{canHistory && <Keyed k="H" label="stock history"><LinkButton variant="ghost" href={`/inventory/history?variation=${stockVar}`}>Stock history</LinkButton></Keyed>}{canLabel && <Keyed k="L" label="print a label"><LinkButton variant="ghost" href={`/products/labels?p=${p.id}`}>Print label</LinkButton></Keyed>}{canAdjust && <LinkButton variant="ghost" href={`/inventory/adjustments/new?variation=${stockVar}`}>Adjust stock</LinkButton>}{canRecipe && <Keyed k="R" label="recipe"><LinkButton variant="ghost" href={`/products/${p.id}/recipe`}>Recipe</LinkButton></Keyed>}</>} />
      <KeyLine keys={[canEdit && ["E", "edit"], canHistory && ["H", "stock history"], canLabel && ["L", "label"], canRecipe && ["R", "recipe"], ["Esc", "back to the list"]]} />
      <div className="grid gap-3 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <h2 className="mb-3 font-bold">Variations & prices</h2>
          <table className="dt">
            <thead><tr><th className="py-1">Variation</th><th className="py-1">SKU</th>{showCost && <th className="py-1 text-right">Cost (exc)</th>}<th className="py-1 text-right">Sell (inc)</th>{opts.priceGroups.map((g) => <th key={g.id} className="py-1 text-right">{g.name}</th>)}</tr></thead>
            <tbody>{p.variations.map((v) => <tr key={v.id} className="border-t border-line-soft"><td className="py-2">{v.name === "DEFAULT" ? (p.variations.length > 1 && p.type === "single" ? <span className="text-ink-soft">Main item</span> : "—") : v.baseVariationId ? <span className="inline-flex items-center gap-1.5">↳ {v.name}{!v.ownPrice && <Badge>main price</Badge>}{!v.ownStock && p.manageStock && <Badge>main stock</Badge>}</span> : v.name}</td><td className="font-mono text-xs">{v.sku}</td>{showCost && <td className="text-right tabular-nums">{m(v.purchasePriceExc)}</td>}<td className="text-right tabular-nums font-semibold">{m(v.sellPriceInc)}</td>{opts.priceGroups.map((g) => <td key={g.id} className="text-right tabular-nums">{m(v.groupPrices[String(g.id)])}</td>)}</tr>)}</tbody>
          </table>
        </Card>
        <Card className="lg:col-span-2">
          <h2 className="mb-3 font-bold">Stock</h2>
          {p.stockFromVariationId ? (
            <p className="text-[12.5px] text-ink-soft">This item keeps no stock of its own — selling it takes {Number(p.stockFromFactor)} × the quantity from <span className="font-medium text-ink">{source?.name ?? "its raw product"}</span>{source ? <> (<a href={`/products/${source.productId}`} className="text-brand hover:underline">open</a>)</> : null}.</p>
          ) : !p.manageStock ? <p className="text-[12.5px] text-ink-soft">Stock is not tracked for this product.</p> : (
            <table className="dt">
              <thead><tr><th className="py-1">Variation</th><th className="py-1">Location</th><th className="py-1 text-right">On hand</th><th className="py-1 text-right">In batches</th><th className="py-1">Last movement</th><th className="py-1 text-right">History</th></tr></thead>
              <tbody>
                {levels.map((l, i) => <tr key={i} className="border-t border-line-soft">
                  <td className="py-2">{l.variation === "DEFAULT" ? (p.variations.length > 1 ? "Main item" : "—") : l.variation}</td><td>{l.location}</td>
                  <td className={`text-right tabular-nums font-semibold ${Number(l.qty) < 0 ? "text-red-700" : Number(l.qty) <= 0 ? "text-ink-soft" : ""}`}>{num2(l.qty)} {unit}</td>
                  <td className="text-right tabular-nums text-ink-soft">{num2(l.layers)}</td>
                  <td className="text-ink-soft">{l.last_at ? `${fmtDateTime(l.last_at)} · ${l.last_type?.replace("_", " ")}` : "—"}</td>
                  <td className="text-right">{can(session, "stock.history") && <a href={`/inventory/history?variation=${l.variation_id}&loc=${l.location_id}`} className="text-brand hover:underline">view</a>}</td>
                </tr>)}
                {levels.length === 0 && <tr><td colSpan={6} className="py-4 text-center text-ink-soft">No stock movements yet at any location.</td></tr>}
              </tbody>
            </table>
          )}
          {levels.some((l) => Number(l.qty) < 0) && <p className="mt-2 text-[11.5px] text-accent-2">Negative on-hand: sold more than was received (overselling is allowed in POS settings). Receive a purchase or an adjustment to correct it.</p>}
        </Card>
        <SaleProfitCard session={session} productId={p.id} sym={sym} />
        {p.enableSerialNumbers && <ProductSerials session={session} productId={p.id} variations={p.variations} />}
        {can(session, "report.sales_items") && <ProductSalesPanel productId={p.id} sym={sym} unit={unit} />}
        {can(session, "manufacturing.production.view_all") && <ProductProductionPanel session={session} productId={p.id} sym={sym} />}
        <Card>
          <h2 className="mb-3 font-bold">Details</h2>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <dt className="text-ink-soft">Category</dt><dd>{opts.categories.find((c) => c.id === p.categoryId)?.name ?? "—"}</dd>
            <dt className="text-ink-soft">Brand</dt><dd>{opts.brands.find((c) => c.id === p.brandId)?.name ?? "—"}</dd>
            <dt className="text-ink-soft">Tax</dt><dd>{opts.taxCats.find((c) => c.id === p.taxCategoryId)?.name ?? "No tax"} · {p.taxMode}</dd>
            <dt className="text-ink-soft">{taxWords(session.business).india ? "HSN" : "HS code"}</dt><dd>{p.hsnCode ?? "—"}</dd>
            <dt className="text-ink-soft">Stock</dt><dd>{p.manageStock ? `tracked${p.alertQuantity ? `, alert at ${p.alertQuantity}` : ""}` : "not tracked"}</dd>
            <dt className="text-ink-soft">Batches / expiry</dt><dd>{[p.trackBatches && "batches", p.trackExpiry && "expiry"].filter(Boolean).join(", ") || "—"}</dd>
            <dt className="text-ink-soft">Flags</dt><dd className="space-x-1">{p.requiresProcessing && <Badge tone="amber">{p.processingType}</Badge>}{p.soldByWeight && <Badge tone="blue">by weight</Badge>}{p.notForSelling && <Badge>raw material</Badge>}{!p.isActive && <Badge tone="red">inactive</Badge>}</dd>
          </dl>
        </Card>
      </div>
    </div>
  );
}
