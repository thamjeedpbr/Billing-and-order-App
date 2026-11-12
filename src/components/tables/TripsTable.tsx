"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { tripsPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof tripsPage>>["rows"][number];

export function TripsTable({ initial, loadMore, sym, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; empty: React.ReactNode }) {
  const tz = useTimeZone();
  const cols: Col<Row>[] = [
    { key: "date", label: "Date", className: "whitespace-nowrap tabular-nums", render: (t) => <Link prefetch={false} href={`/lanes/trips/${t.id}`} className="font-medium text-brand hover:underline">{fmtDate(t.tripDate, tz)}</Link> },
    { key: "lane", label: "Lane", className: "whitespace-nowrap", render: (t) => <>{t.laneName}{t.laneCode && <span className="ml-1.5 font-mono text-[11.5px] text-ink-soft">{t.laneCode}</span>}</> },
    { key: "rep", label: "Rep", className: "text-ink-soft", render: (t) => t.repName },
    { key: "stops", label: "Stops", align: "right", render: (t) => <>{t.visited} / {t.stops}{t.skipped > 0 && <span className="text-accent-2"> · {t.skipped} skipped</span>}</> },
    { key: "sold", label: "Sold", align: "right", render: (t) => fmt(t.salesTotal, sym) },
    { key: "collected", label: "Collected", align: "right", render: (t) => <span className="font-semibold text-accent">{fmt(t.collected, sym)}</span> },
    { key: "status", label: "Status", render: (t) => <Badge tone={t.status === "in_progress" ? "green" : t.status === "cancelled" ? "red" : "neutral"}>{t.status === "in_progress" ? "running" : t.status}</Badge> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(t) => t.id} rowHref={(t) => `/lanes/trips/${t.id}`} empty={empty} />;
}
