import { notFound } from "next/navigation";
import Link from "next/link";
import { eq, sql } from "drizzle-orm";
import { can, requirePermission } from "@/lib/auth/session";
import { myLocationsSql } from "@/lib/auth/locations";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { getProduct } from "@/lib/services/products";
import { getRecipe } from "@/lib/services/manufacturing";
import { productRecipes, type RecipeView } from "@/lib/services/recipe-profit";
import { posOrdersOf } from "@/lib/pos-orders";
import { makesWhenSold } from "@/lib/make-when-sold";
import { Alert, Badge, Card, EmptyState, LinkButton, RecordHeader, Stat } from "@/components/ui";
import { RecipeForm } from "@/components/manufacturing/RecipeForm";
import { InstructionsBox } from "@/components/manufacturing/InstructionsBox";
import { SaleProfitCard } from "@/components/products/SaleProfitCard";
import { ProductProductionPanel } from "@/components/products/ProductProductionPanel";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { num2, qty } from "@/lib/format";

/**
 * Product › Recipe (modules/products.md): what it is made of, how to prepare it and what it earns, edited here without
 * leaving the product. `?edit=<recipe>` / `?new=1` open the recipe editor, which comes back here.
 */
export default async function ProductRecipe({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const session = await requirePermission("manufacturing.recipe.view");
  const id = Number((await params).id), sp = await searchParams;
  const p = can(session, "product.view") ? await getProduct(session, id) : null;
  if (!p) notFound();
  const here = `/products/${p.id}/recipe`, b = session.business!, sym = b.currencySymbol, db = await getDb();
  const kitchenPrint = posOrdersOf(b.settings as Record<string, unknown>).kotInstructions;
  const onSale = makesWhenSold(b);
  const canSeeCost = can(session, "manufacturing.recipe.view_cost"), canNew = can(session, "manufacturing.recipe.create"), canEdit = can(session, "manufacturing.recipe.update");
  const [unit] = p.unitId ? await db.select({ n: s.units.shortName }).from(s.units).where(eq(s.units.id, p.unitId)) : [];

  if (sp.edit) {
    const r = await getRecipe(Number(sp.edit), session);
    if (!r || !r.outputs.some((o) => o.productId === p.id)) notFound();
    return <RecipeForm initial={r} sym={sym} canSeeCost={canSeeCost} canSave={canEdit} backHref={here} kitchenPrint={kitchenPrint} makesWhenSold={onSale} />;
  }
  const first = p.variations.find((v) => !v.baseVariationId) ?? p.variations[0];
  if (sp.new && canNew && p.manageStock && first) return <RecipeForm sym={sym} canSeeCost={canSeeCost} backHref={here} kitchenPrint={kitchenPrint} makesWhenSold={onSale}
    seed={{ productId: p.id, variationId: first.id, name: p.name + (first.name === "DEFAULT" ? "" : ` - ${first.name}`), unit: unit?.n ?? "", sellPriceInc: first.sellPriceInc, sellPriceExc: first.sellPriceExc }} />;

  const recipes = await productRecipes(session, p.id);
  const source = p.stockFromVariationId ? (await db.select({ name: s.products.name, id: s.products.id }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).where(eq(s.variations.id, p.stockFromVariationId)))[0] : null;
  const short = recipes.length && p.manageStock ? (await db.execute<{ q: string }>(sql`select coalesce(sum(-sl.qty_on_hand), 0)::text as q from stock_levels sl where sl.product_id = ${p.id} and sl.qty_on_hand < 0 and ${myLocationsSql(session, "sl.location_id")}`))[0]?.q : "0";
  const canMake = can(session, "manufacturing.production.create");
  return (
    <div>
      <RecordHeader backHref={`/products/${p.id}`} title={p.name} code={p.sku ?? undefined} meta="Recipe"
        actions={<>{recipes[0] && canEdit && <LinkButton href={`${here}?edit=${recipes[0].id}`} variant="primary" hotkey="F2" data-hotkey="new">Edit recipe</LinkButton>}{recipes[0] && canMake && <LinkButton variant="ghost" href={`/manufacturing/productions/new?recipe=${recipes[0].id}`}>Make a batch</LinkButton>}{recipes.length > 0 && canNew && p.manageStock && <LinkButton variant="ghost" href={`${here}?new=1`}>Add another recipe</LinkButton>}<LinkButton variant="ghost" href={`/products/${p.id}`}>Product</LinkButton></>} />
      {Number(short) > 0 && <div className="mb-3"><Alert>{`${qty(Number(short))} ${unit?.n ?? ""} sold that no batch has made yet. Make a batch: until then the profit reports can't count what they really cost.`}</Alert></div>}
      <div className="grid items-start gap-3 lg:grid-cols-3">
        {recipes.length === 0 && <div className="lg:col-span-3">{source
          ? <EmptyState title="This product has no recipe of its own" hint={<>It takes its stock from <Link href={`/products/${source.id}`} className="text-brand hover:underline">{source.name}</Link> when it is sold, and its cost with it. A recipe belongs on that product.</>} />
          : !p.manageStock ? <EmptyState title="This product can't have a recipe yet" hint="A recipe puts finished stock in. Turn on stock tracking for this product first." action={can(session, "product.update") && <LinkButton href={`/products/${p.id}/edit`} variant="primary">Edit product</LinkButton>} />
          : <EmptyState title="No recipe yet" hint="Write what goes into it and how to prepare it. You then see what one costs to make and what it earns." action={canNew && <LinkButton href={`${here}?new=1`} variant="primary" hotkey="F2" data-hotkey="new">Add a recipe</LinkButton>} />}</div>}
        {recipes.map((r) => <RecipeCards key={r.id} r={r} productId={p.id} sym={sym} here={here} canEdit={canEdit} kitchenPrint={kitchenPrint} onSale={onSale} canSettings={can(session, "settings.business")} only={recipes.length === 1} />)}
        <SaleProfitCard session={session} productId={p.id} sym={sym} recipes={p.stockFromVariationId ? undefined : recipes} />
        <ProductProductionPanel session={session} productId={p.id} sym={sym} />
      </div>
    </div>
  );
}

function RecipeCards({ r, productId, sym, here, canEdit, kitchenPrint, onSale, canSettings, only }: { r: RecipeView; productId: number; sym: string; here: string; canEdit: boolean; kitchenPrint: boolean; onSale: boolean; canSettings: boolean; only: boolean }) {
  const m = (v: string | null | undefined) => (v == null ? "—" : `${sym}${num2(v)}`), pct = (v: number | null | undefined) => (v == null ? "" : `${num2(v)}% margin`), b = r.batch;
  const mine = r.outputs.find((o) => o.productId === productId) ?? r.outputs[0]!, one = mine.unit || "unit", many = r.outputs.length > 1;
  return (
    <>
      <div className="lg:col-span-2 flex flex-col gap-3">
        {b && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label={`Cost of 1 ${one}`} value={m(mine.unitCost)} hint={r.noCost.length ? "too low: a cost is missing" : "at today's costs"} />
          <Stat label="Price without tax" value={m(mine.sell)} />
          {b.profit != null && <Stat label={`Profit on 1 ${one}`} value={m(mine.profit)} tone={Number(mine.profit) < 0 ? "red" : "blue"} hint={pct(mine.margin)} />}
          {b.profit != null && <Stat label="Profit of a batch" value={m(b.profit)} tone={Number(b.profit) < 0 ? "red" : "neutral"} hint={many ? `${r.outputs.length} products together` : `makes ${qty(Number(mine.quantity))} ${mine.unit}`} />}
        </div>}
        {r.noCost.length > 0 && <Alert>{`No cost known for ${r.noCost.join(", ")}. Receive it into stock or write its purchase price, or this recipe looks cheaper than it is.`}</Alert>}
        <Card>
          <div className="mb-2 flex flex-wrap items-center gap-2"><h2 className="font-bold">{r.name}</h2>{r.isDefault && !only && <Badge tone="blue">used first</Badge>}{!r.isActive && <Badge>switched off</Badge>}<span className="flex-1" />{canEdit && <Link href={`${here}?edit=${r.id}`} className="text-[13px] font-semibold text-brand hover:underline">Edit</Link>}</div>
          <div className="overflow-x-auto"><table className="dt">
            <thead><tr><th>What goes in</th><th className="num">For a batch</th>{b && <><th className="num">Unit cost</th><th className="num">Cost</th></>}</tr></thead>
            <tbody>
              {r.ingredients.map((i, n) => <tr key={n}><td><Link href={`/products/${i.productId}`} className="hover:underline">{i.name}</Link>{Number(i.waste) > 0 && <span className="text-[11.5px] text-ink-soft"> · {qty(Number(i.waste))}% waste counted</span>}</td><td className="num">{qty(Number(i.gross))} {i.unit}</td>{b && <><td className="num">{m(i.unitCost)}</td><td className="num">{m(i.cost)}</td></>}</tr>)}
              {b && <><tr><td className="text-ink-soft">Production cost</td><td /><td /><td className="num">{m(b.production)}</td></tr><tr className="font-semibold"><td>Cost of a batch</td><td /><td /><td className="num">{m(b.cost)}</td></tr></>}
            </tbody>
          </table></div>
          <p className="mt-2 text-[12px] text-ink-soft">{!mine.isPrimary ? "Batches put this by-product in stock. Selling it does not take ingredients out."
            : !r.makeWhenSold ? "Selling it does not take the ingredients out: this recipe is left out. Enter a batch instead, or edit the recipe."
            : onSale ? "Sold with none in stock, the ingredients go out with the bill."
            : <>Selling it does not take the ingredients out: enter a batch. {canSettings ? <Link href="/settings/business" className="text-brand hover:underline">Or have every sale do it, in Business settings</Link> : "The owner can have every sale do it, in Business settings."}</>}</p>
        </Card>
      </div>
      <Card>
        <h2 className="mb-2 font-bold">How to prepare</h2>
        <InstructionsBox key={`${r.id}:${r.instructions}:${r.printInstructions}`} id={r.id} text={r.instructions ?? ""} print={r.printInstructions} canSave={canEdit} kitchenPrint={kitchenPrint} canSettings={canSettings} />
      </Card>
      {(many || !b) && <Card className="lg:col-span-3">
        <h2 className="mb-2 font-bold">What comes out</h2>
        <div className="overflow-x-auto"><table className="dt">
          <thead><tr><th>Product</th><th className="num">Makes</th>{b && <><th className="num">Share of cost</th><th className="num">Cost of 1</th></>}<th className="num">Price without tax</th>{b?.profit != null && <><th className="num">Profit on 1</th><th className="num">Margin</th><th className="num">Profit in a batch</th></>}</tr></thead>
          <tbody>
            {r.outputs.map((o) => <tr key={o.variationId}><td>{o.productId === productId ? <b>{o.name}</b> : <Link href={`/products/${o.productId}/recipe`} className="text-brand hover:underline">{o.name}</Link>}</td><td className="num">{qty(Number(o.quantity))} {o.unit}</td>{b && <><td className="num">{qty(Number(o.share))}%</td><td className="num">{m(o.unitCost)}</td></>}<td className="num">{m(o.sell)}</td>{b?.profit != null && <><td className={`num ${Number(o.profit) < 0 ? "text-red-700" : ""}`}>{m(o.profit)}</td><td className="num">{o.margin == null ? "—" : `${num2(o.margin)}%`}</td><td className={`num font-semibold ${Number(o.batchProfit) < 0 ? "text-red-700" : ""}`}>{m(o.batchProfit)}</td></>}</tr>)}
            {b?.profit != null && <tr className="font-semibold"><td>Whole batch</td><td /><td /><td /><td className="num">{m(b.sales)}</td><td /><td className="num">{b.margin == null ? "—" : `${num2(b.margin)}%`}</td><td className={`num ${Number(b.profit) < 0 ? "text-red-700" : "text-brand"}`}>{m(b.profit)}</td></tr>}
          </tbody>
        </table></div>
      </Card>}
    </>
  );
}
