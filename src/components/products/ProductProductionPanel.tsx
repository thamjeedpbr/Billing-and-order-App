import Link from "next/link";
import type { Session } from "@/lib/auth/session";
import { productProductionCosting, type Batch } from "@/lib/services/product-costing";
import { openPlansForProduct } from "@/lib/services/planning";
import { Badge, Card } from "@/components/ui";
import { fmtDate, num2, qty } from "@/lib/format";

const q = (v: string | null | undefined) => qty(Number(v ?? 0));

/**
 * Product page › Production (modules/production-planning.md §Product page): for a product made in house —
 * what goes into one unit and what it costs, batch by batch (the latest on top, the rest as history), and the
 * profit each batch made when it was sold. Nothing shows for a product no recipe makes.
 */
export async function ProductProductionPanel({ session, productId, sym }: { session: Session; productId: number; sym: string }) {
  const data = await productProductionCosting(session, productId);
  if (!data || (!data.recipes.length && !data.batches.length)) return null;
  const plans = await openPlansForProduct(session, productId);
  const m = (v: string | null | undefined) => (v == null ? "—" : `${sym}${num2(v)}`);
  const [current, ...history] = data.batches;
  const s = data.summary;
  return (
    <Card className="lg:col-span-2">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="font-bold">Production</h2>
        <span className="text-[12px] text-ink-soft">made in house · cost per unit from each batch</span>
        <span className="ml-auto" />
        {data.recipes.map((r) => <Link key={r.id} href={`/manufacturing/recipes/${r.id}`} className="rounded border border-line px-1.5 py-0.5 text-[12px] hover:bg-zebra">{r.name}{r.isDefault && " ★"} <span className="text-ink-soft">makes {q(r.makes)} {r.unit}{r.byProduct ? " (by-product)" : ""}</span></Link>)}
      </div>

      {s && <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Kpi label="Made" value={`${q(s.made)}`} hint={`${s.batches} batch${s.batches > 1 ? "es" : ""} · ${q(s.remaining)} left`} />
        {data.showCost && <Kpi label="Avg cost / unit" value={m(s.avgUnitCost)} hint={current ? `latest ${m(current.unitCost)}` : undefined} />}
        {data.showMoney && <Kpi label="Sold" value={m(s.revenue)} hint={`${q(s.sold)} units · cost ${m(s.cogs)}`} />}
        {data.showMoney && <Kpi label="Profit" value={m(s.profit)} tone={Number(s.profit) < 0 ? "red" : "blue"} hint={`${s.margin != null ? `${num2(s.margin)}% margin` : "nothing sold yet"}${s.profitPerUnit ? ` · ${m(s.profitPerUnit)} / unit` : ""}`} />}
      </div>}

      {current ? <>
        <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Current batch</div>
        <BatchCard b={current} m={m} showCost={data.showCost} showMoney={data.showMoney} open />
      </> : <p className="text-[12.5px] text-ink-soft">No batch made yet — finalise a production to see its cost here.</p>}

      {history.length > 0 && <>
        <div className="mb-1 mt-3 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">History</div>
        <div className="overflow-auto rounded-md border border-line">
          <table className="dt">
            <thead><tr><th>Batch</th><th>Date</th><th className="num">Made</th>{data.showCost && <><th className="num">Materials / unit</th><th className="num">Production / unit</th><th className="num">Cost / unit</th></>}<th className="num">Sold</th>{data.showMoney && <><th className="num">Profit</th><th className="num">Margin</th></>}</tr></thead>
            <tbody>{history.map((b) => { const made = Number(b.made); const diff = current && data.showCost ? Number(b.unitCost) - Number(current.unitCost) : 0; return (
              <tr key={`${b.docId}-${b.variation}`}>
                <td><Link href={`/manufacturing/productions/${b.docId}`} className="font-medium text-brand hover:underline">{b.docNo ?? `#${b.docId}`}</Link>{b.lot && <span className="ml-1 font-mono text-[11px] text-ink-soft">{b.lot}</span>}</td>
                <td className="tabular-nums">{fmtDate(b.date)}</td>
                <td className="num">{q(b.made)} {b.unit}</td>
                {data.showCost && <><td className="num">{m(made ? String(Number(b.materialCost) / made) : null)}</td><td className="num">{m(made ? String(Number(b.productionCost) / made) : null)}</td>
                  <td className="num font-semibold">{m(b.unitCost)}{Math.abs(diff) > 0.005 && <div className={`text-[10.5px] font-normal ${diff > 0 ? "text-ink-soft" : "text-red-700"}`}>{diff > 0 ? "▲" : "▼"} {num2(Math.abs(diff))} vs now</div>}</td></>}
                <td className="num">{Number(b.sold) ? q(b.sold) : "—"}</td>
                {data.showMoney && <><td className={`num ${Number(b.profit) < 0 ? "text-red-700" : ""}`}>{Number(b.sold) ? m(b.profit) : "—"}</td><td className="num text-ink-soft">{b.margin != null ? `${num2(b.margin)}%` : "—"}</td></>}
              </tr>); })}</tbody>
          </table>
        </div>
        <details className="mt-1 text-[12.5px]"><summary className="cursor-pointer text-brand">Raw materials of every batch</summary>
          <div className="mt-2 flex flex-col gap-2">{history.map((b) => <BatchCard key={`${b.docId}-${b.variation}`} b={b} m={m} showCost={data.showCost} showMoney={data.showMoney} />)}</div>
        </details>
      </>}

      {plans.length > 0 && <div className="mt-3 text-[12.5px]"><span className="text-ink-soft">In open plans: </span>{plans.map((p, i) => <span key={p.id}>{i > 0 && ", "}<Link href={`/manufacturing/plans/${p.id}`} className="text-brand hover:underline">{p.planNo}</Link>{p.dueDate && <span className="text-ink-soft"> due {fmtDate(p.dueDate)}</span>}{p.needs && Number(p.needs) > 0 && <span className="text-ink-soft"> (needs {q(p.needs)})</span>}</span>)}</div>}
      {data.showMoney && <p className="mt-2 text-[11px] text-ink-soft">Cost per unit = the raw materials the batch used at their FIFO cost + its share of the recipe&apos;s production cost. Profit = what the units of that batch sold for (exc tax, net of returns) − their cost.</p>}
    </Card>
  );
}

function Kpi({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "red" | "blue" }) {
  return <div className="rounded-md border border-line-soft bg-zebra px-2.5 py-1.5"><div className="text-[11px] text-ink-soft">{label}</div><div className={`text-[16px] font-bold tabular-nums ${tone === "red" ? "text-red-700" : tone === "blue" ? "text-brand" : ""}`}>{value}</div>{hint && <div className="text-[11px] text-ink-soft">{hint}</div>}</div>;
}

function BatchCard({ b, m, showCost, showMoney, open }: { b: Batch; m: (v: string | null | undefined) => string; showCost: boolean; showMoney: boolean; open?: boolean }) {
  const made = Number(b.made);
  return (
    <div className={`rounded-md border ${open ? "border-accent" : "border-line"} bg-white`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-soft px-3 py-1.5 text-[12.5px]">
        <Link href={`/manufacturing/productions/${b.docId}`} className="font-semibold text-brand hover:underline">{b.docNo ?? `#${b.docId}`}</Link>
        <span className="tabular-nums">{fmtDate(b.date)}</span><span className="text-ink-soft">{b.location}</span>
        {b.recipeName && <span className="text-ink-soft">{b.recipeName}</span>}
        {b.planNo && <Link href={`/manufacturing/plans/${b.planId}`} className="text-ink-soft hover:underline">plan {b.planNo}</Link>}
        {b.variation !== "DEFAULT" && <Badge tone="neutral">{b.variation}</Badge>}
        {b.lot && <span className="font-mono text-[11px] text-ink-soft">lot {b.lot}</span>}
        <span className="ml-auto">made <b>{q(b.made)} {b.unit}</b> · {q(b.remaining)} left</span>
      </div>
      <table className="dt">
        <thead><tr><th>Raw material</th><th className="num">Used in batch</th><th className="num">Per 1 {b.unit || "unit"}</th>{showCost && <><th className="num">Cost in batch</th><th className="num">Cost per 1 {b.unit || "unit"}</th></>}</tr></thead>
        <tbody>
          {b.materials.map((x) => <tr key={x.variationId}><td><Link href={`/products/${x.productId}`} className="hover:underline">{x.name}</Link></td><td className="num">{q(x.qty)} {x.unit}</td><td className="num">{qty(Number(x.perUnit))} {x.unit}</td>
            {showCost && <><td className="num">{m(x.cost)}</td><td className="num">{m(x.costPerUnit)}</td></>}</tr>)}
          {showCost && <>
            <tr className="border-t border-line"><td className="text-ink-soft">Raw materials</td><td /><td />{<><td className="num">{m(b.materialCost)}</td><td className="num">{m(made ? String(Number(b.materialCost) / made) : null)}</td></>}</tr>
            <tr><td className="text-ink-soft">Production cost</td><td /><td /><td className="num">{m(b.productionCost)}</td><td className="num">{m(made ? String(Number(b.productionCost) / made) : null)}</td></tr>
            <tr className="font-semibold"><td>Cost of the batch{Number(b.share) < 99.99 && <span className="ml-1 text-[11px] font-normal text-ink-soft">({num2(b.share)}% of the batch — the rest went to its other outputs)</span>}</td><td /><td /><td className="num">{m(b.totalCost)}</td><td className="num text-brand">{m(b.unitCost)}</td></tr>
          </>}
        </tbody>
      </table>
      {showMoney && <div className="flex flex-wrap gap-x-4 border-t border-line-soft px-3 py-1.5 text-[12.5px]">
        <span>Sold <b>{q(b.sold)}</b> of {q(b.made)}</span><span>for <b>{m(b.revenue)}</b></span><span>cost {m(b.cogs)}</span>
        <span className={Number(b.profit) < 0 ? "font-semibold text-red-700" : "font-semibold text-brand"}>profit {m(b.profit)}{b.margin != null && ` · ${num2(b.margin)}%`}</span>
        {Number(b.sold) > 0 && <span className="text-ink-soft">{m(String((Number(b.revenue) - Number(b.cogs)) / Number(b.sold)))} per unit</span>}
      </div>}
    </div>
  );
}
