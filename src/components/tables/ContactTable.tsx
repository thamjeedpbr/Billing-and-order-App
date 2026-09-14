"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import type { contactsPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof contactsPage>>["rows"][number];
export function ContactTable({ initial, loadMore, sort, sortLink, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; empty: React.ReactNode }) {
  const cols: Col<Row>[] = [
    { key: "n", label: "#", align: "right", className: "w-10", render: (_r, i) => <span className="text-ink-soft">{i + 1}</span> },
    { key: "code", label: "Code", sort: "code", render: (r) => <span className="font-mono text-[12px]">{r.code}</span> },
    { key: "name", label: "Name", sort: "name", render: (r) => <><Link href={`/contacts/${r.id}`} className="font-medium text-brand hover:underline">{r.displayName}</Link>{r.isDefault && <> <Badge tone="blue">walk-in</Badge></>}</> },
    { key: "mobile", label: "Mobile", sort: "mobile", render: (r) => <span className="tabular-nums">{r.mobile}</span> },
    { key: "gst", label: "GSTIN", render: (r) => <span className="font-mono text-[12px]">{r.taxNumber ?? "—"}</span> },
    { key: "type", label: "Type", render: (r) => r.kind === "both" ? <Badge tone="amber">both</Badge> : <Badge>{r.kind}</Badge> },
    { key: "open", label: "Opening", sort: "opening", align: "right", render: (r) => Number(r.openingBalance) ? `${Number(r.openingBalance).toLocaleString("en-IN")} ${r.openingBalanceType === "payable" ? "(we owe)" : ""}` : "—" },
    { key: "status", label: "Status", render: (r) => r.isActive ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/contacts/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} />;
}
