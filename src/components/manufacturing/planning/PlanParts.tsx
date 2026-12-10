"use client";
import Link from "next/link";
import type { CalcMaterial, CalcStep } from "@/lib/services/planning-calc";
import { Badge } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { qty } from "@/lib/format";

const n = (v: string | null | undefined) => Number(v ?? 0);
const q = (v: string | null | undefined) => qty(n(v));

/**
 * Materials needed (modules/production-planning.md §Screens): every raw material of every step, against free stock,
 * other plans' holds and open purchase orders. Short in red; a semi-finished item says the plan makes it.
 */
export function MaterialsTable({ rows, sym, showCost, mode }: { rows: CalcMaterial[]; sym: string; showCost: boolean; mode: "draft" | "live" | "closed" }) {
  if (!rows.length) return <p className="rounded-md border border-line bg-white px-3 py-4 text-center text-[13px] text-ink-soft">No raw materials — the recipes have no ingredients.</p>;
  return (
    <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
      <table className="dt">
        <thead><tr>
          <th>Material</th><th className="num">{mode === "live" ? "Still needed" : "Needed"}</th><th className="num">In stock</th><th className="num" title="Held by other open plans">Other plans</th>
          <th className="num">On order</th><th className="num">Free</th><th className="num">Short</th>{showCost && <th className="num">Est. cost</th>}
        </tr></thead>
        <tbody>
          {rows.map((m) => { const short = n(m.short) > 0; return (
            <tr key={m.variationId} className={short ? "bg-red-50/50" : ""}>
              <td><Link href={`/products/${m.productId}`} className="font-medium hover:underline">{m.name}</Link>{m.make && <span className="ml-1.5"><Badge tone="blue">Made in this plan</Badge></span>}</td>
              <td className="num font-semibold">{q(m.needed)} <span className="text-[11px] font-normal text-ink-soft">{m.unit}</span></td>
              <td className="num">{q(m.inStock)}</td>
              <td className="num text-ink-soft">{n(m.held) ? q(m.held) : "—"}</td>
              <td className="num text-ink-soft">{n(m.onOrder) ? q(m.onOrder) : "—"}</td>
              <td className="num">{q(m.free)}</td>
              <td className="num">{m.make ? <span className="text-brand">make {q(m.make)}</span> : short ? <b className="text-red-700">{q(m.short)}</b> : <span className="text-ink-soft">—</span>}</td>
              {showCost && <td className="num text-ink-soft">{m.estCost ? fmt(m.estCost, sym) : "—"}</td>}
            </tr>); })}
        </tbody>
      </table>
    </div>
  );
}

type StepX = CalcStep & { productions?: Array<{ id: number; docNo: string | null; status: string }>; ready?: boolean };

/** Steps in the order they must be made: semi-finished first (deepest level), then what was asked for. */
export function StepsList({ steps, sym, showCost, onMake, canMake }: { steps: StepX[]; sym: string; showCost: boolean; onMake?: (key: string) => void; canMake?: boolean }) {
  const ordered = [...steps].sort((a, b) => b.level - a.level || a.name.localeCompare(b.name));
  const byKey = new Map(steps.map((s) => [s.key, s]));
  return (
    <div className="flex flex-col gap-2">
      {ordered.map((s, i) => {
        const prods = s.productions ?? [];
        const done = prods.some((p) => p.status === "final");
        return (
          <div key={s.key} className={`rounded-md border bg-white px-3 py-2 shadow-[var(--shadow)] ${done ? "border-line-soft opacity-80" : "border-line"}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="grid h-6 w-6 place-items-center rounded-full bg-brand-soft text-[12px] font-bold text-brand">{i + 1}</span>
              <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-2.5rem)]">
                <div className="font-semibold">Make {q(s.quantity)} {s.unit} {s.name} {s.kind === "semi" && <span className="ml-1 text-[11.5px] font-normal text-ink-soft">semi-finished</span>}</div>
                <div className="text-[12px] text-ink-soft">{s.recipeName} × {q(s.multiplier)}{s.feeds.length > 0 && ` · for ${s.feeds.map((k) => byKey.get(k)?.name ?? "").filter(Boolean).join(", ")}`}
                  {s.outputs.length > 1 && ` · also makes ${s.outputs.filter((o) => o.variationId !== s.variationId).map((o) => `${q(o.quantity)} ${o.unit} ${o.name}`).join(", ")}`}</div>
              </div>
              {showCost && s.estCost && <div className="text-right text-[12px] text-ink-soft max-sm:flex max-sm:w-full max-sm:gap-2 max-sm:pl-8">est. {fmt(s.estCost, sym)}{s.estUnitCost && <div>{fmt(s.estUnitCost, sym)} / {s.unit || "unit"}</div>}</div>}
              {prods.map((p) => <Link key={p.id} href={`/manufacturing/productions/${p.id}`} className="rounded border border-line px-1.5 py-0.5 text-[12px] hover:bg-zebra">{p.docNo ?? "Draft"} <Badge tone={p.status === "final" ? "green" : "neutral"}>{p.status === "final" ? "Done" : "Draft"}</Badge></Link>)}
              {s.ready !== undefined && !done && !prods.length && (s.ready ? <Badge tone="green">Ready</Badge> : <Badge tone="red">Waiting for stock</Badge>)}
              {onMake && canMake && !prods.length && <button type="button" onClick={() => onMake(s.key)} className="rounded border border-accent px-2 py-0.5 text-[12px] font-semibold text-accent hover:bg-brand-soft max-sm:ml-auto max-sm:h-9 max-sm:px-4 max-sm:text-[13px]">Make</button>}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5 pl-8">
              {s.ingredients.map((g) => <span key={g.variationId} className="rounded bg-zebra px-1.5 py-0.5 text-[12px]">{g.name} <b className="tabular-nums">{q(g.quantity)}</b> {g.unit}{n(g.wastePercent) > 0 && <span className="text-ink-soft"> (+{q(g.wastePercent)}% waste)</span>}</span>)}
            </div>
          </div>
        );
      })}
    </div>
  );
}
