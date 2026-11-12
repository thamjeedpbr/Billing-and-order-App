"use client";
import type { ReactNode } from "react";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { Badge } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { DeviceListRow } from "@/lib/services/used-devices";
import { STATUS_PILL } from "./status";


export function UsedDeviceTable({ initial, loadMore, sym, showCost, empty }: { initial: Page<DeviceListRow>; loadMore: (page: number) => Promise<{ rows: DeviceListRow[]; total: number }>; sym: string; showCost: boolean; empty: ReactNode }) {
  const tz = useTimeZone();
  const cols: Col<DeviceListRow>[] = [
    { key: "phone", label: "Phone", mobile: "title", render: (r) => <span className="font-semibold">{[r.brand, r.model, r.storage].filter(Boolean).join(" ") || "—"}{r.colour ? <span className="font-normal text-ink-soft"> · {r.colour}</span> : null}</span> },
    { key: "imei", label: "IMEI", mobile: "sub", render: (r) => <span className="font-mono text-[13px]">{r.imei}</span> },
    { key: "doc", label: "UD no.", mobile: "sub", render: (r) => <span className="text-ink-soft">{r.docNo ?? "—"} · {fmtDate(r.boughtAt, tz)}</span> },
    { key: "grade", label: "Grade", mobile: "hide", render: (r) => (r.grade ? <Badge tone={r.grade === "D" ? "red" : r.grade === "A" ? "green" : "neutral"}>{r.grade}</Badge> : "—") },
    { key: "days", label: "Days", align: "right", mobile: "hide", render: (r) => <span className={r.days > 60 && r.status === "in_stock" ? "font-semibold text-stop" : ""}>{r.days}</span> },
    ...(showCost ? [{ key: "cost", label: "Cost", align: "right" as const, mobile: "hide" as const, render: (r: DeviceListRow) => (r.cost != null ? fmt(r.cost, sym) : "—") }] : []),
    { key: "asking", label: "Asking", align: "right", mobile: "value", render: (r) => (r.askingPrice != null ? <b>{fmt(r.askingPrice, sym)}</b> : "—") },
    { key: "status", label: "Status", mobile: "badge", render: (r) => { const p = STATUS_PILL[r.status] ?? { label: r.status, tone: "neutral" as const }; return <span className="flex gap-1"><Badge tone={p.tone}>{p.label}</Badge>{r.status === "in_stock" && !r.listed && <Badge tone="amber">Not listed</Badge>}</span>; } },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.serialId} rowHref={(r) => `/used-devices/${r.serialId}`} empty={empty} />;
}
