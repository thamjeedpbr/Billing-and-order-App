"use client";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import type { plansPage } from "@/lib/services/list-actions";
import { fmtDate } from "@/lib/format";

type Row = Awaited<ReturnType<typeof plansPage>>["rows"][number];
export const PLAN_TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { draft: "neutral", approved: "blue", in_production: "blue", done: "green", cancelled: "red" };
export const PLAN_LABEL: Record<string, string> = { draft: "Draft", approved: "Approved", in_production: "In production", done: "Done", cancelled: "Cancelled" };

/** Production plans (modules/production-planning.md §Screens): red when something is short or the plan is late. */
export function PlanTable({ initial, loadMore, sym, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; empty: React.ReactNode }) {
  const cols: Col<Row>[] = [
    { key: "no", label: "Plan", render: (r) => <div className="leading-tight"><div className="font-medium text-brand">{r.plan_no}</div><div className="text-[11.5px] text-ink-soft">{fmtDate(r.plan_date)}</div></div> },
    { key: "due", label: "Due", render: (r) => r.due_date ? <span className={r.late ? "font-semibold text-red-700" : ""}>{fmtDate(r.due_date)}</span> : <span className="text-ink-soft">—</span> },
    { key: "what", label: "What to make", render: (r) => <div className="max-w-80 truncate">{r.first_target ?? "—"}{r.targets > 1 && <span className="ml-1 text-[11.5px] text-ink-soft">+{r.targets - 1}</span>}</div> },
    { key: "loc", label: "Location", render: (r) => <span className="text-ink-soft">{r.location_name}</span> },
    { key: "progress", label: "Progress", render: (r) => r.status === "draft" ? <span className="text-[12px] text-ink-soft">not approved</span> : (
      <div className="flex items-center gap-2"><div className="h-[7px] w-28 overflow-hidden rounded bg-[#E3E9F2]"><div className="h-full bg-accent" style={{ width: `${r.progress}%` }} /></div><span className="text-[12px] tabular-nums text-ink-soft">{Math.round(r.progress)}%</span></div>) },
    { key: "short", label: "Short", align: "right", render: (r) => r.short_count ? <span className="font-semibold text-red-700">{r.short_count} item{r.short_count > 1 ? "s" : ""}</span> : <span className="text-ink-soft">—</span> },
    { key: "cost", label: "Est. cost", align: "right", render: (r) => r.est_total ? <span className="tabular-nums">{fmt(r.est_total, sym)}</span> : <span className="text-ink-soft">—</span> },
    { key: "status", label: "Status", render: (r) => r.late ? <Badge tone="red">Late</Badge> : <Badge tone={PLAN_TONE[r.status] ?? "neutral"}>{PLAN_LABEL[r.status] ?? r.status}</Badge> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/manufacturing/plans/${r.id}`} empty={empty} />;
}
