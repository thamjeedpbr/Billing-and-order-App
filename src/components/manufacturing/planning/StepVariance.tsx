import Link from "next/link";
import type { VarianceStep } from "@/lib/services/plan-variance";
import { Badge } from "@/components/ui";
import { num2, qty } from "@/lib/format";

const q = (v: string | null | undefined) => (v == null ? "—" : qty(Number(v)));

/** A difference: ▲ more / ▼ less, red when it costs more or makes less. */
function Diff({ v, money, sym, goodWhenUp }: { v: string | null | undefined; money?: boolean; sym?: string; goodWhenUp?: boolean }) {
  if (v == null) return <span className="text-ink-soft">—</span>;
  const n = Number(v);
  if (Math.abs(n) < 0.005) return <span className="text-ink-soft">same</span>;
  const bad = goodWhenUp ? n < 0 : n > 0;
  return <span className={bad ? "font-semibold text-red-700" : "font-semibold text-accent"}>{n > 0 ? "▲ +" : "▼ −"}{money ? `${sym}${num2(Math.abs(n))}` : qty(Math.abs(n))}</span>;
}

/**
 * modules/production-planning.md §Plan vs real life: one plan step — what the plan said (output, materials with their
 * waste allowance, production cost) against what the finalised productions really used and cost.
 */
export function StepVariance({ s, sym, title, compact }: { s: VarianceStep; sym: string; title?: React.ReactNode; compact?: boolean }) {
  const m = (v: string | null | undefined) => (v == null ? "—" : `${sym}${num2(v)}`);
  const showCost = s.planned.totalCost != null;
  const a = s.actual;
  return (
    <div className="overflow-auto rounded-md border border-line bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-line-soft bg-zebra px-3 py-1.5 text-[12.5px]">
        {title ?? <span className="font-semibold">{s.name}</span>}
        <span className="text-ink-soft">{s.recipeName}</span>
        <span className="ml-auto" />
        <Badge tone={s.state === "done" ? "green" : s.state === "in_progress" ? "amber" : "neutral"}>{s.state === "done" ? "made" : s.state === "in_progress" ? "draft" : "not made yet"}</Badge>
      </div>
      <table className="dt">
        <thead><tr><th /><th className="num">Planned</th><th className="num">Actual</th><th className="num">Difference</th></tr></thead>
        <tbody>
          <tr className="font-semibold"><td>Made ({s.unit || "units"})</td><td className="num">{q(s.planned.qty)}</td><td className="num">{a ? q(a.qty) : "—"}</td><td className="num"><Diff v={s.diff?.qty} goodWhenUp /></td></tr>
          {a && Number(a.wasted) > 0 && <tr><td className="text-ink-soft">Wasted output</td><td className="num">—</td><td className="num text-red-700">{q(a.wasted)}</td><td className="num text-ink-soft">{a.yieldPct ? `${num2(a.yieldPct)}% yield` : ""}</td></tr>}
          {Number(s.planned.wasteAllowance) > 0 && <tr><td className="text-ink-soft">Material waste allowed in the plan</td><td className="num">{q(s.planned.wasteAllowance)}</td><td className="num" /><td /></tr>}
          {showCost && <>
            <tr><td className="text-ink-soft">Raw materials</td><td className="num">{m(s.planned.materialCost)}</td><td className="num">{a ? m(a.materialCost) : "—"}</td><td className="num"><Diff v={s.diff?.materialCost} money sym={sym} /></td></tr>
            <tr><td className="text-ink-soft">Production cost (labour, power, …)</td><td className="num">{m(s.planned.productionCost)}</td><td className="num">{a ? m(a.productionCost) : "—"}</td><td className="num"><Diff v={s.diff?.productionCost} money sym={sym} /></td></tr>
            <tr className="font-semibold"><td>Batch cost</td><td className="num">{m(s.planned.totalCost)}</td><td className="num">{a ? m(a.totalCost) : "—"}</td><td className="num"><Diff v={s.diff?.totalCost} money sym={sym} /></td></tr>
            <tr className="font-semibold"><td>Cost per {s.unit || "unit"}</td><td className="num">{m(s.planned.unitCost)}</td><td className="num text-brand">{a ? m(a.unitCost) : "—"}</td><td className="num"><Diff v={s.diff?.unitCost} money sym={sym} /></td></tr>
          </>}
        </tbody>
      </table>
      {!compact && s.materials.length > 0 && <table className="dt border-t border-line">
        <thead><tr><th>Material</th><th className="num">Planned</th><th className="num">of which waste</th><th className="num">Used</th><th className="num">Difference</th>{showCost && <><th className="num">Planned cost</th><th className="num">Actual cost</th><th className="num">Difference</th></>}</tr></thead>
        <tbody>{s.materials.map((x) => <tr key={x.variationId}>
          <td><Link href={`/products/${x.productId}`} className="hover:underline">{x.name}</Link>{x.note === "extra" && <span className="ml-1 text-[11px] text-accent-2">not in plan</span>}{x.note === "not_used" && <span className="ml-1 text-[11px] text-ink-soft">not used</span>}</td>
          <td className="num">{q(x.plannedQty)} {x.unit}</td><td className="num text-ink-soft">{Number(x.wasteAllowance) ? q(x.wasteAllowance) : "—"}</td>
          <td className="num">{x.actualQty == null ? "—" : `${q(x.actualQty)} ${x.unit}`}</td><td className="num"><Diff v={x.diffQty} /></td>
          {showCost && <><td className="num">{m(x.plannedCost)}</td><td className="num">{m(x.actualCost)}</td><td className="num"><Diff v={x.diffCost} money sym={sym} /></td></>}
        </tr>)}</tbody>
      </table>}
    </div>
  );
}
