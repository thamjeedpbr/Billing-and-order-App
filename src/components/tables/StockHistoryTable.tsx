"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { docHref } from "@/components/documents/ListCells";
import { fmt } from "@/components/documents/money";
import { fmtDateTime, qty } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { stockHistoryPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof stockHistoryPage>>["rows"][number];

const TYPE_TONE: Record<string, "green" | "red" | "blue" | "amber" | "neutral"> = { purchase: "green", opening: "green", adjustment_in: "green", transfer_in: "green", sale_return: "green", production_in: "green", sale: "red", adjustment_out: "red", transfer_out: "amber", purchase_return: "red", production_out: "amber", revaluation: "neutral", refurbish_out: "amber" };
const TYPE_LABEL: Record<string, string> = { adjustment_in: "adjusted in", adjustment_out: "adjusted out", transfer_in: "transfer in", transfer_out: "transfer out", sale_return: "sale return", purchase_return: "purchase return", production_in: "produced", production_out: "used in production", revaluation: "cost change", refurbish_out: "used in a refurbish" };

/**
 * One variation's stock ledger, newest first, in the list style: the movement (document + what kind, when · who
 * underneath), where (batch underneath), the change (+ in / − out, cost underneath) and the running balance.
 */
export function StockHistoryTable({ initial, loadMore, unit, sym }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; unit: string; sym: string }) {
  const tz = useTimeZone();
  const cols: Col<Row>[] = [
    { key: "doc", label: "Movement", render: (r) => {
      const href = docHref(r.docType, r.m.documentId, r.docParentId);
      return (<div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          {href ? <Link prefetch={false} href={href} className="font-mono font-semibold text-brand hover:underline">{r.docNo ?? "—"}</Link> : <span className="font-mono font-semibold">{r.docNo ?? "—"}</span>}
          <Badge tone={TYPE_TONE[r.m.type] ?? "neutral"}>{TYPE_LABEL[r.m.type] ?? r.m.type.replace("_", " ")}</Badge>
        </div>
        <div className="whitespace-nowrap text-[11.5px] tabular-nums text-ink-soft">{fmtDateTime(r.m.movedAt, tz)}{r.by && <> · {r.by}</>}</div>
        {r.soldAs && <div className="text-[11.5px] text-ink-soft">as <span className="font-medium text-ink">{r.soldAs}</span></div>}
      </div>);
    } },
    { key: "loc", label: "Location", render: (r) => (<>
      <div className="text-[12.5px]">{r.location}</div>
      {r.lot && <div className="font-mono text-[11px] text-ink-soft">batch {r.lot}</div>}
    </>) },
    { key: "chg", label: "Change", align: "right", render: (r) => {
      const q = Number(r.m.quantity);
      return (<div className="leading-tight">
        <div className={`whitespace-nowrap font-semibold tabular-nums ${q > 0 ? "text-accent" : q < 0 ? "text-red-700" : ""}`}>{q > 0 ? "+" : q < 0 ? "−" : ""}{qty(Math.abs(q))} <span className="font-normal text-ink-soft">{unit}</span></div>
        {r.m.unitCost && Number(r.m.unitCost) > 0 && <div className="whitespace-nowrap text-[10.5px] tabular-nums text-ink-soft">@ {fmt(r.m.unitCost, sym)}</div>}
      </div>);
    } },
    { key: "bal", label: "Balance", align: "right", render: (r) => <span className={`whitespace-nowrap font-semibold tabular-nums ${Number(r.balance) < 0 ? "text-red-700" : ""}`}>{qty(r.balance)} <span className="font-normal text-ink-soft">{unit}</span></span> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.m.id} rowHref={(r) => docHref(r.docType, r.m.documentId, r.docParentId) ?? ""} empty={<div className="py-8 text-center text-ink-soft">No movements yet.</div>} />;
}
