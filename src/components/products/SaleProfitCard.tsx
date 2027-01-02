import Link from "next/link";
import type { Session } from "@/lib/auth/session";
import { saleProfit, type CostFrom, type RecipeView, type SaleProfit } from "@/lib/services/recipe-profit";
import { Card } from "@/components/ui";
import { num2, qty } from "@/lib/format";

const FROM: Record<CostFrom, string> = { stock: "average of the stock now", last: "last stock that came in", recipe: "recipe, at today's costs", price: "purchase price" };

/** What one sale of this product earns at today's price and cost, and the same for the products cut from its stock. */
export async function SaleProfitCard({ session, productId, sym, recipes }: { session: Session; productId: number; sym: string; recipes?: RecipeView[] }) {
  const data = await saleProfit(session, productId, recipes);
  if (!data || !data.own.some((r) => Number(r.sell) > 0) && !data.others.length) return null;
  return (
    <Card className="lg:col-span-2">
      <h2 className="mb-1 font-bold">Profit on one sale</h2>
      <p className="mb-2 text-[12px] text-ink-soft">At today&apos;s price and cost, before any discount.</p>
      <div className="overflow-x-auto"><table className="dt">
        <thead><tr><th>Item</th><th className="num">Price without tax</th><th className="num">Cost</th><th className="num">Profit</th><th className="num">Margin</th></tr></thead>
        <tbody>
          {data.own.map((r) => <Row key={r.variationId} r={r} sym={sym} />)}
          {data.others.length > 0 && <tr><td colSpan={5} className="!pt-3 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Products that take their stock from this one</td></tr>}
          {data.others.map((r) => <Row key={r.variationId} r={r} sym={sym} link />)}
        </tbody>
      </table></div>
    </Card>
  );
}

function Row({ r, sym, link }: { r: SaleProfit; sym: string; link?: boolean }) {
  const m = (v: string | null) => (v == null ? "—" : `${sym}${num2(v)}`), loss = Number(r.profit) < 0;
  return (
    <tr>
      <td>{link ? <Link href={`/products/${r.productId}`} className="text-brand hover:underline">{r.name}</Link> : r.name}{r.unit && <span className="text-ink-soft"> / {r.unit}</span>}
        <div className="text-[11.5px] text-ink-soft">{r.takes ? <>Takes {qty(Number(r.takes.quantity))} {r.takes.unit} of {link ? r.takes.name : <Link href={`/products/${r.takes.productId}`} className="text-brand hover:underline">{r.takes.name}</Link>}{r.takes.unitCost && ` at ${m(r.takes.unitCost)}`}</> : r.from ? `Cost: ${FROM[r.from]}` : "No cost yet: receive stock, or write a purchase price"}</div></td>
      <td className="num">{m(r.sell)}</td><td className="num">{m(r.cost)}</td>
      <td className={`num font-semibold ${loss ? "text-red-700" : "text-brand"}`}>{m(r.profit)}</td>
      <td className={`num ${loss ? "text-red-700" : ""}`}>{r.margin == null ? "—" : `${num2(r.margin)}%`}</td>
    </tr>
  );
}
