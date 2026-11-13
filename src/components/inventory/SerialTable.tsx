"use client";
import type { ReactNode } from "react";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { Badge } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { SerialListRow } from "@/lib/services/serials";
import { SERIAL_STATUS } from "./serial-status";

/** IMEI / serials list (Stock › IMEI / serials): one row per unit; a row opens its history. */
export function SerialTable({ initial, loadMore, empty, showProduct = true }: { initial: Page<SerialListRow>; loadMore: (page: number) => Promise<{ rows: SerialListRow[]; total: number }>; empty: ReactNode; showProduct?: boolean }) {
  const tz = useTimeZone();
  const cols: Col<SerialListRow>[] = [
    { key: "imei", label: "IMEI / serial", mobile: "title", render: (r) => <span className="font-mono text-[13px] font-semibold">{r.serialNumber}{r.serial2 ? <span className="font-normal text-ink-soft"> / {r.serial2}</span> : null}</span> },
    ...(showProduct ? [{ key: "item", label: "Item", mobile: "sub" as const, render: (r: SerialListRow) => <span>{r.productName}{r.variationName !== "DEFAULT" ? <span className="text-ink-soft"> · {r.variationName}</span> : null}</span> }] : []),
    { key: "loc", label: "Shop", mobile: "sub", render: (r) => r.locationName ?? "—" },
    { key: "who", label: "Sold to", mobile: "hide", render: (r) => (r.status === "sold" ? <span>{r.customerName ?? "Walk-in"}{r.saleDocNo ? <span className="text-ink-soft"> · {r.saleDocNo}</span> : null}</span> : "—") },
    { key: "date", label: "Received / sold", mobile: "hide", render: (r) => <span className="text-ink-soft">{fmtDate(r.status === "sold" ? r.soldAt : r.receivedAt, tz) || "—"}</span> },
    { key: "warranty", label: "Warranty to", mobile: "hide", render: (r) => (r.warrantyUntil ? fmtDate(r.warrantyUntil, tz) : "—") },
    { key: "status", label: "Status", mobile: "badge", render: (r) => { const s = SERIAL_STATUS[r.status] ?? { label: r.status, tone: "neutral" as const }; return <Badge tone={s.tone}>{s.label}</Badge>; } },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/inventory/serials?q=${encodeURIComponent(r.serialNumber)}`} empty={empty} />;
}
