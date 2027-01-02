"use client";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { DocCell } from "@/components/documents/ListCells";
import { fmt } from "@/components/documents/money";
import type { productionsPage } from "@/lib/services/list-actions";
import { qty } from "@/lib/format";

type Row = Awaited<ReturnType<typeof productionsPage>>["rows"][number];
const TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { final: "green", draft: "neutral", cancelled: "red" };
const LABEL: Record<string, string> = { final: "finalised" };

/**
 * Productions in the list style: number over the date (who underneath), what was made (recipe underneath), where,
 * yield (produced, with expected / wasted underneath and the yield % as the badge), batch cost (unit cost underneath).
 */
export function ProductionTable({ initial, loadMore, sym, empty, showCost = true }: { showCost?: boolean; initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; empty: React.ReactNode }) {
  const cols: Col<Row>[] = [
    { key: "no", label: "Production", render: (r) => <DocCell no={r.docNo ?? `Draft #${r.id}`} href={`/manufacturing/productions/${r.id}`} date={r.docDate} withTime={false} extra={r.createdBy} /> },
    { key: "out", label: "Output & recipe", render: (r) => {
      const recipe = (r.meta as { recipeName?: string | null })?.recipeName ?? null;
      return (<div className="min-w-0 max-w-72">
        <div>{r.primaryOutput ? <span className="font-medium">{r.primaryOutput.name}</span> : <span className="text-ink-soft">—</span>}{r.byProductsCount > 0 && <span className="ml-1 text-[11px] text-ink-soft">+{r.byProductsCount} by-product{r.byProductsCount > 1 ? "s" : ""}</span>}</div>
        <div className="truncate text-[11.5px] text-ink-soft" title={recipe ?? ""}>{r.forBill && `sold on ${r.forBill} · `}{recipe ? `recipe: ${recipe}` : "ad-hoc (no recipe)"}</div>
      </div>);
    } },
    { key: "loc", label: "Location", render: (r) => <span className="text-ink-soft">{r.locationName}</span> },
    { key: "yield", label: "Yield", align: "right", render: (r) => {
      const o = r.primaryOutput; if (!o) return <span className="text-ink-soft">—</span>;
      const made = Number(o.quantity), expected = Number(o.expectedQty ?? 0), wasted = Number(o.wastedQty ?? 0);
      const pct = expected > 0 ? (made / expected) * 100 : null;
      const badge = r.status !== "final" || pct == null ? null : <Badge tone={pct >= 99.5 ? "green" : pct >= 90 ? "amber" : "red"}>{Math.round(pct)}%</Badge>;
      const sub = [expected > 0 ? `expected ${qty(expected)}` : null, wasted > 0 ? `wasted ${qty(wasted)}` : null].filter(Boolean).join(" · ");
      return (
        <div className="flex items-center justify-end gap-2.5">
          <div className="text-right text-[12.5px] leading-tight">
            <div className="whitespace-nowrap font-semibold tabular-nums">{qty(made)}{o.unit && <span className="font-normal text-ink-soft"> {o.unit}</span>}</div>
            {sub && <div className="whitespace-nowrap text-[10.5px] tabular-nums text-ink-soft">{sub}</div>}
          </div>
          <div className="w-[52px] shrink-0 text-left">{badge}</div>
        </div>);
    } },
    { key: "cost", label: "Batch cost", align: "right", render: (r) => r.status === "final"
      ? <div className="leading-tight"><div className="whitespace-nowrap font-semibold tabular-nums">{fmt(r.grandTotal, sym)}</div>{r.primaryOutput && <div className="whitespace-nowrap text-[10.5px] tabular-nums text-ink-soft">@ {fmt(r.primaryOutput.unitCost, sym)}{r.primaryOutput.unit ? ` / ${r.primaryOutput.unit}` : ""}</div>}</div>
      : <span className="text-ink-soft">—</span> },
    { key: "status", label: "Status", render: (r) => <Badge tone={TONE[r.status] ?? "neutral"}>{LABEL[r.status] ?? r.status}</Badge> },
  ];
  return <InfiniteTable columns={showCost ? cols : cols.filter((c) => c.key !== "cost")} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/manufacturing/productions/${r.id}`} empty={empty} />;
}
