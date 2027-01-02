import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { getProduction } from "@/lib/services/manufacturing";
import { Badge, Card, LinkButton, RecordHeader } from "@/components/ui";
import { ProductionActions } from "@/components/manufacturing/ProductionActions";
import { fmt } from "@/components/documents/money";
import { fmtDate, fmtDateTime, num2, qty } from "@/lib/format";
import { productionPlan } from "@/lib/services/plan-variance";
import { StepVariance } from "@/components/manufacturing/planning/StepVariance";

const TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { final: "green", draft: "neutral", cancelled: "red" };

export default async function ProductionView({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("manufacturing.production.view_all");
  const { id } = await params;
  const d = await getProduction(Number(id), session);
  if (!d) notFound();
  const plan = await productionPlan(session, d.id);
  const forSale = !!(d.meta as { madeForSale?: boolean } | null)?.madeForSale && d.parentId != null;
  const sym = session.business!.currencySymbol; const showCost = can(session, "manufacturing.recipe.view_cost");
  const meta = d.meta as { recipeId?: number | null; recipeName?: string | null; batchMultiplier?: number; productionCost?: number; productionCostType?: string };
  const ingCost = d.ingredients.reduce((a, l) => a + Number(l.lineTotal ?? 0), 0);
  const prodCost = Number(d.grandTotal ?? 0) - ingCost;
  return (
    <div>
      <RecordHeader backHref="/manufacturing/productions" title={d.docNo ? `Production ${d.docNo}` : `Draft production #${d.id}`} meta={<>{d.locationName} · {fmtDate(d.docDate)} · {meta.recipeName ? <Link href={`/manufacturing/recipes/${meta.recipeId}`} className="text-brand hover:underline">{meta.recipeName}</Link> : "ad-hoc"}{meta.batchMultiplier && meta.batchMultiplier !== 1 ? ` × ${meta.batchMultiplier}` : ""}</>}
        pills={<Badge tone={TONE[d.status] ?? "neutral"}>{d.status}</Badge>}
        actions={<>
          {d.status === "draft" && can(session, "manufacturing.production.update") && <LinkButton href={`/manufacturing/productions/${d.id}/edit`} variant="primary" hotkey="F2" data-hotkey="new">Edit / finalise</LinkButton>}
          {d.status === "final" && meta.recipeId && can(session, "manufacturing.production.create") && <LinkButton href={`/manufacturing/productions/new?recipe=${meta.recipeId}`}>Produce again</LinkButton>}
          <LinkButton href={`/print/production/${d.id}`} target="_blank" variant="ghost">Print production order</LinkButton>
          <ProductionActions id={d.id} status={d.status} canCancel={can(session, "manufacturing.production.cancel") && !(forSale && d.status === "final")} />
        </>} />
      {forSale && <p className="mb-3 text-[13px] text-ink-soft">Made by itself when it was sold. <Link href={`/sales/${d.parentId}`} className="font-semibold text-brand hover:underline">Open the bill</Link>{d.status === "final" && ": cancelling or editing it puts the ingredients back."}</p>}
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-3">
          {plan?.step && <div>
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Plan vs actual{plan.step.productions.length > 1 && " — every production of this step together"}</div>
            <StepVariance s={plan.step} sym={sym} title={<span>From plan <Link href={`/manufacturing/plans/${plan.planId}`} className="font-semibold text-brand hover:underline">{plan.planNo}</Link> · <b>{plan.step.kind === "semi" ? "make" : ""} {qty(Number(plan.step.planned.qty))} {plan.step.unit} {plan.step.name}</b></span>} />
            {d.status === "draft" && <p className="mt-1 text-[11.5px] text-ink-soft">Change what really happened in Edit — the material used, wasted output, the production cost — then finalise. The plan keeps what it planned; this table shows the difference.</p>}
          </div>}
          <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
            <div className="border-b border-line-soft bg-zebra px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Outputs</div>
            <table className="dt">
              <thead><tr><th className="w-8 num">#</th><th>Product</th><th className="num">Expected</th><th className="num">Produced</th><th className="num">Wasted</th><th className="num">Yield</th><th className="num">Share</th>{showCost && <><th className="num">Unit cost</th><th className="num">Cost</th></>}<th>Batch</th><th>Expiry</th></tr></thead>
              <tbody>{d.outputs.map((l, i) => { const exp = Number(l.expectedQty ?? 0), act = Number(l.quantity); return (
                <tr key={l.id}>
                  <td className="num text-ink-soft">{i + 1}</td>
                  <td><Link href={`/inventory/history?variation=${l.variationId}&loc=${d.locationId}`} className="font-medium text-brand hover:underline">{l.productName}</Link>{l.variationName !== "DEFAULT" && ` - ${l.variationName}`}</td>
                  <td className="num">{qty(exp)}</td><td className="num font-semibold text-accent">+{qty(act)} {l.unit}</td><td className="num">{Number(l.wastedQty) ? qty(Number(l.wastedQty)) : "—"}</td>
                  <td className={`num ${exp > 0 && act / exp < 0.9 ? "text-accent-2" : ""}`}>{exp > 0 ? `${num2((act / exp) * 100)}%` : "—"}</td>
                  <td className="num">{l.costSharePercent ? `${num2(Number(l.costSharePercent))}%` : "—"}</td>
                  {showCost && <><td className="num">{d.status !== "draft" ? fmt(l.unitPriceExc, sym) : "—"}</td><td className="num">{d.status !== "draft" ? fmt(l.lineTotal, sym) : "—"}</td></>}
                  <td className="font-mono text-[12px]">{l.lotNumber ?? "—"}</td><td className="tabular-nums">{l.expiryDate ? fmtDate(l.expiryDate) : "—"}</td>
                </tr>); })}</tbody>
            </table>
          </div>
          <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
            <div className="border-b border-line-soft bg-zebra px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Inputs consumed</div>
            <table className="dt">
              <thead><tr><th className="w-8 num">#</th><th>Material</th><th className="num">Qty</th>{showCost && <><th className="num">FIFO unit cost</th><th className="num">Cost</th></>}<th>Note</th></tr></thead>
              <tbody>{d.ingredients.map((l, i) => (
                <tr key={l.id}>
                  <td className="num text-ink-soft">{i + 1}</td>
                  <td><Link href={`/inventory/history?variation=${l.variationId}&loc=${d.locationId}`} className="font-medium text-brand hover:underline">{l.productName}</Link>{l.variationName !== "DEFAULT" && ` - ${l.variationName}`}</td>
                  <td className="num font-semibold text-red-700">−{qty(Number(l.quantity))} {l.unit}</td>
                  {showCost && <><td className="num">{d.status !== "draft" ? fmt(l.unitPriceExc, sym) : "—"}</td><td className="num">{d.status !== "draft" ? fmt(l.lineTotal, sym) : "—"}</td></>}
                  <td className="text-ink-soft">{l.note ?? ""}</td>
                </tr>))}</tbody>
            </table>
          </div>
        </div>
        <div className="flex flex-col gap-3">
          {showCost && <Card><h2>Batch cost</h2><dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
            <dt className="text-ink-soft">Materials (FIFO)</dt><dd className="text-right tabular-nums">{d.status !== "draft" ? fmt(ingCost, sym) : "—"}</dd>
            <dt className="text-ink-soft">Production cost</dt><dd className="text-right tabular-nums">{d.status !== "draft" ? fmt(prodCost, sym) : `${meta.productionCost ?? 0}${meta.productionCostType === "percentage" ? "%" : ""}`}</dd>
            <dt className="font-semibold">Total</dt><dd className="text-right font-semibold tabular-nums">{d.status !== "draft" ? fmt(d.grandTotal, sym) : "—"}</dd>
          </dl>{d.status === "draft" && <p className="mt-1 text-[11.5px] text-ink-soft">Costs are computed when the batch is finalised.</p>}</Card>}
          <Card><h2>Details</h2><dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
            {plan && <><dt className="text-ink-soft">Plan</dt><dd><Link href={`/manufacturing/plans/${plan.planId}`} className="text-brand hover:underline">{plan.planNo}</Link></dd></>}
            <dt className="text-ink-soft">By</dt><dd>{d.createdByName}</dd><dt className="text-ink-soft">Created</dt><dd>{fmtDateTime(d.createdAt)}</dd>
            {d.finalisedAt && <><dt className="text-ink-soft">Finalised</dt><dd>{fmtDateTime(d.finalisedAt)}</dd></>}
            {d.cancelledAt && <><dt className="text-ink-soft">Cancelled</dt><dd>{fmtDateTime(d.cancelledAt)}{d.cancelledReason && ` — ${d.cancelledReason}`}</dd></>}
          </dl></Card>
          {d.notes && <Card><h2>Notes</h2><p className="whitespace-pre-wrap text-[13px]">{d.notes}</p></Card>}
        </div>
      </div>
    </div>
  );
}
