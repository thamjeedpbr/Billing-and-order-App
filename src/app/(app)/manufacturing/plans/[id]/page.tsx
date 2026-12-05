import Link from "next/link";
import { notFound } from "next/navigation";
import Decimal from "decimal.js";
import { requirePermission, can } from "@/lib/auth/session";
import { getPlan } from "@/lib/services/planning";
import { Alert, Badge, RecordHeader } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDate, fmtDateTime, qty } from "@/lib/format";
import { PLAN_LABEL, PLAN_TONE } from "@/components/manufacturing/planning/PlanTable";
import { MaterialsTable } from "@/components/manufacturing/planning/PlanParts";
import { PlanActions, PlanSteps } from "@/components/manufacturing/planning/PlanActions";
import { StepVariance } from "@/components/manufacturing/planning/StepVariance";
import { getDb } from "@/lib/db/client";
import { planVariance } from "@/lib/services/plan-variance";

const H = ({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) => <div className="mb-1 flex items-center gap-2"><h2 className="text-[12px] font-semibold uppercase tracking-wider text-ink-soft">{children}</h2><span className="ml-auto" />{right}</div>;
const SOURCE: Record<string, string> = { manual: "By hand", sales_order: "Sales order", low_stock: "Low stock", forecast: "From sales", what_can_i_make: "What can I make" };

/** A production plan (modules/production-planning.md §Screens D): what to make, how far it got, what it needs, what to buy. */
export default async function PlanView({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("mfg_planning.view");
  const { id } = await params;
  const p = await getPlan(Number(id), session);
  if (!p) notFound();
  const sym = session.business!.currencySymbol; const tz = session.business!.timeZone;
  const showCost = can(session, "manufacturing.recipe.view_cost");
  const live = p.status === "approved" || p.status === "in_production";
  const shortCount = p.materials.filter((m) => Number(m.short) > 0).length;
  const day = new Date().toLocaleDateString("en-CA", { timeZone: tz });
  const late = !!p.due_date && p.due_date < day && (live || p.status === "draft");
  const prods = p.docs.filter((d) => d.kind === "production" && d.status !== "cancelled");
  const buys = p.docs.filter((d) => d.kind === "purchase");
  const openSteps = p.steps.some((s) => !s.productions.length);
  const canMake = live && can(session, "mfg_planning.convert") && can(session, "manufacturing.production.create");
  const planned = p.targets.reduce((a, t) => a.plus(t.quantity), new Decimal(0));
  const made = p.targets.reduce((a, t) => a.plus(Decimal.min(t.made, t.quantity)), new Decimal(0));
  const pct = planned.gt(0) ? made.div(planned).mul(100).toNumber() : 0;
  // planned vs what really happened, for every step that has a finalised production
  const variance = p.status === "draft" ? [] : (await planVariance(await getDb(), session, [p.id])).filter((v) => v.state === "done");
  return (
    <div>
      <RecordHeader backHref="/manufacturing/plans" title={`Plan ${p.plan_no}`}
        meta={<>{p.location_name} · planned {fmtDate(p.plan_date)}{p.due_date && <> · due <span className={late ? "font-semibold text-red-700" : ""}>{fmtDate(p.due_date)}</span></>}{p.approved_by && <> · approved by {p.approved_by}{p.approved_at && ` ${fmtDateTime(p.approved_at, tz)}`}</>}</>}
        pills={<>{late && <Badge tone="red">Late</Badge>}<Badge tone={PLAN_TONE[p.status] ?? "neutral"}>{PLAN_LABEL[p.status] ?? p.status}</Badge></>}
        actions={<PlanActions id={p.id} status={p.status} shortCount={shortCount} open={openSteps} hasDrafts={prods.some((d) => d.status === "draft")}
          can={{ update: can(session, "mfg_planning.update"), approve: can(session, "mfg_planning.approve"), convert: can(session, "mfg_planning.convert"), cancel: can(session, "mfg_planning.cancel"), delete: can(session, "mfg_planning.delete"),
            make: can(session, "manufacturing.production.create"), buy: can(session, "purchase.create") }} />} />
      {p.calcError && <div className="mb-3"><Alert>{p.calcError}</Alert></div>}
      {p.status === "draft" && <div className="mb-3"><Alert tone="info">Draft — nothing is held yet. Approve the plan to hold its materials and start making.</Alert></div>}

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="flex min-w-0 flex-col gap-4">
          <section>
            <H right={p.status !== "draft" && <span className="text-[12px] text-ink-soft">{Math.round(pct)}% made</span>}>What to make</H>
            <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
              <table className="dt">
                <thead><tr><th>Product</th><th>Recipe</th><th className="num">Planned</th><th className="num">Made</th><th className="w-36">Progress</th><th>Due</th><th>From</th></tr></thead>
                <tbody>{p.targets.map((t) => { const tp = Number(t.quantity) > 0 ? Math.min(100, (Number(t.made) / Number(t.quantity)) * 100) : 0; return (
                  <tr key={t.id}>
                    <td><Link href={`/products/${t.productId}`} className="font-medium hover:underline">{t.name}</Link></td>
                    <td className="text-ink-soft">{t.recipeId ? <Link href={`/manufacturing/recipes/${t.recipeId}`} className="hover:underline">{t.recipeName}</Link> : "—"}</td>
                    <td className="num font-semibold">{qty(Number(t.quantity))} <span className="text-[11px] font-normal text-ink-soft">{t.unit}</span></td>
                    <td className="num">{Number(t.made) ? qty(Number(t.made)) : "—"}</td>
                    <td><div className="h-[7px] w-28 overflow-hidden rounded bg-[#E3E9F2]"><div className="h-full bg-accent" style={{ width: `${tp}%` }} /></div></td>
                    <td className="tabular-nums">{t.dueDate ? fmtDate(t.dueDate) : "—"}</td>
                    <td className="text-[12px]"><span className="text-ink-soft">{SOURCE[t.source] ?? t.source}</span>{t.links.map((l) => <div key={l.documentLineId}><Link href={`/sales/orders/${l.docId}`} className="text-brand hover:underline">{l.docNo ?? "Order"}</Link>{l.contact && <span className="text-ink-soft"> · {l.contact}</span>}</div>)}</td>
                  </tr>); })}</tbody>
              </table>
            </div>
          </section>

          <section>
            <H right={shortCount > 0 ? <span className="rounded-full bg-red-50 px-2 py-0.5 text-[12px] font-semibold text-red-700">{shortCount} short</span> : p.materials.length ? <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[12px] font-semibold text-brand">Nothing short</span> : null}>
              Materials {live ? "still needed" : "needed"}</H>
            <MaterialsTable rows={p.materials} sym={sym} showCost={showCost} mode={live ? "live" : p.status === "draft" ? "draft" : "closed"} />
            {live && <p className="mt-1 text-[11.5px] text-ink-soft">Live: what the steps not made yet still need, against stock now. Steps already made are left out.</p>}
          </section>

          <section>
            <H>Steps — in the order they must be made</H>
            {p.steps.length ? <PlanSteps id={p.id} steps={p.steps} sym={sym} showCost={showCost} canMake={canMake} /> : <p className="text-[13px] text-ink-soft">No steps.</p>}
            {p.warnings.length > 0 && <ul className="mt-2 list-disc pl-5 text-[12px] text-ink-soft">{p.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
          </section>

          {variance.length > 0 && <section>
            <H right={can(session, "mfg_planning.report") && <Link href="/reports/plan-variance" className="text-[12px] text-brand hover:underline">Plan variance report</Link>}>Plan vs actual — what really happened</H>
            <div className="flex flex-col gap-2">{variance.map((v) => <StepVariance key={v.key} s={v} sym={sym}
              title={<span><b>{v.kind === "semi" ? "Make " : ""}{v.name}</b>{v.productions.filter((x) => x.status === "final").map((x) => <Link key={x.id} href={`/manufacturing/productions/${x.id}`} className="ml-2 text-brand hover:underline">{x.docNo ?? `#${x.id}`}</Link>)}</span>} />)}</div>
            <p className="mt-1 text-[11.5px] text-ink-soft">Planned = worked out when the plan was approved (materials with their waste allowance, the recipe&apos;s production cost). Actual = what the finalised productions used and cost.</p>
          </section>}
        </div>

        <aside className="flex flex-col gap-3">
          {showCost && p.estTotal && <div className="gbox p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Estimated cost</div>
            <div className="text-[20px] font-bold tabular-nums">{fmt(p.estTotal, sym)}</div>
            {p.steps.filter((s) => s.kind === "target" && s.estUnitCost).map((s) => <div key={s.key} className="flex justify-between text-[12px] text-ink-soft"><span>{s.name}</span><span className="tabular-nums">{fmt(s.estUnitCost ?? 0, sym)} / {s.unit || "unit"}</span></div>)}
            <p className="mt-1 text-[11px] text-ink-soft">Worked out when approved. The real cost of each batch is on its production.</p>
          </div>}
          <div className="gbox p-3">
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Productions</div>
            {prods.length ? prods.map((d) => <Link key={d.id} href={`/manufacturing/productions/${d.id}`} className="flex items-center justify-between py-0.5 text-[13px] hover:underline"><span>{d.doc_no ?? `Draft #${d.id}`}</span><Badge tone={d.status === "final" ? "green" : "neutral"}>{d.status === "final" ? "Done" : "Draft"}</Badge></Link>)
              : <p className="text-[12px] text-ink-soft">{live ? "None yet — press Make." : "Made after approval."}</p>}
          </div>
          <div className="gbox p-3">
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Purchase orders</div>
            {buys.length ? buys.map((d) => <Link key={d.id} href={`/purchases/${d.id}`} className="block py-0.5 text-[13px] hover:underline"><div className="flex justify-between"><span>{d.doc_no}</span><span className="text-[12px] text-ink-soft">{d.status.replace("_", " ")}</span></div>
              <div className="text-[11.5px] text-ink-soft">{d.contact}{d.expected_at && ` · expected ${fmtDate(d.expected_at)}`}</div></Link>)
              : <p className="text-[12px] text-ink-soft">{shortCount && live ? "Short items can be bought with Buy shortages." : "None."}</p>}
          </div>
          {p.notes && <div className="gbox p-3 text-[13px]"><div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Notes</div>{p.notes}</div>}
          <p className="px-1 text-[11.5px] text-ink-soft">Created by {p.created_by || "—"} · {fmtDateTime(p.created_at, tz)}{p.closed_at && <> · closed {fmtDateTime(p.closed_at, tz)}</>}</p>
        </aside>
      </div>
    </div>
  );
}
