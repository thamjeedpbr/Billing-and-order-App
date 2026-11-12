"use client";
import type { ReactNode } from "react";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { Badge } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { RentalRow } from "@/lib/services/rental-queries";
import { STATUS_LABEL, STATUS_TONE } from "./util";
import { PhoneText } from "@/components/phone/PhoneText";

export function RentalTable({ initial, loadMore, sym, empty }: { initial: Page<RentalRow>; loadMore: (page: number) => Promise<{ rows: RentalRow[]; total: number }>; sym: string; empty: ReactNode }) {
  const tz = useTimeZone();
  const cols: Col<RentalRow>[] = [
    { key: "no", label: "Rent no", render: (r) => <span className="font-mono font-semibold">{r.rentNo}</span> },
    { key: "customer", label: "Customer", render: (r) => <><div className="font-medium">{r.customer}</div><div className="text-[11.5px] text-ink-soft"><PhoneText value={r.mobile} /></div></> },
    { key: "dates", label: "Start → end", render: (r) => <span className={`tabular-nums text-[12.5px] ${r.overdue ? "font-semibold text-red-700" : ""}`}>{fmtDateTime(r.startAt, tz)} → {fmtDateTime(r.endAt, tz)}</span> },
    { key: "items", label: "Items", render: (r) => <span className="text-[12.5px]">{r.items}{r.status === "out" && r.back > 0 ? ` · ${r.back} of ${r.out + r.back} back` : ""}{r.delivery ? " · delivery" : ""}</span> },
    { key: "status", label: "Status", render: (r) => <span className="flex gap-1"><Badge tone={STATUS_TONE[r.status] ?? "neutral"}>{STATUS_LABEL[r.status] ?? r.status}</Badge>{r.overdue && <Badge tone="red">overdue</Badge>}</span> },
    { key: "total", label: "Total", align: "right", render: (r) => <span className="font-semibold tabular-nums">{fmt(r.total, sym)}{r.due && Number(r.due) > 0 && <div className="text-[11px] font-normal text-accent-2">due {fmt(r.due, sym)}</div>}</span> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/rentals/${r.id}`} empty={empty} rowClassName={(r) => (r.overdue ? "bg-red-50/40" : undefined)} />;
}
