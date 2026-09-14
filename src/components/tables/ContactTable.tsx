"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import type { contactsPage } from "@/lib/services/list-actions";
import { RowActions } from "@/components/ui/RowActions";
import { setContactActive } from "@/lib/services/contacts";
import { qty } from "@/lib/format";

type Row = Awaited<ReturnType<typeof contactsPage>>["rows"][number];
export function ContactTable({ initial, loadMore, sort, sortLink, empty, kind, can }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; empty: React.ReactNode; kind: "customer" | "supplier"; can: { update: boolean; deactivate: boolean; purchase: boolean } }) {
  const cols: Col<Row>[] = [
    { key: "n", label: "#", align: "right", className: "w-10", render: (_r, i) => <span className="text-ink-soft">{i + 1}</span> },
    { key: "code", label: "Code", sort: "code", render: (r) => <span className="font-mono text-[12px]">{r.code}</span> },
    { key: "name", label: "Name", sort: "name", render: (r) => <><Link prefetch={false} href={`/contacts/${r.id}`} className="font-medium text-brand hover:underline">{r.displayName}</Link>{r.isDefault && <> <Badge tone="blue">walk-in</Badge></>}</> },
    { key: "mobile", label: "Mobile", sort: "mobile", render: (r) => <span className="tabular-nums">{r.mobile}</span> },
    { key: "gst", label: "GSTIN", render: (r) => <span className="font-mono text-[12px]">{r.taxNumber ?? "—"}</span> },
    { key: "type", label: "Type", render: (r) => r.kind === "both" ? <Badge tone="amber">both</Badge> : <Badge>{r.kind}</Badge> },
    { key: "open", label: "Opening", sort: "opening", align: "right", render: (r) => Number(r.openingBalance) ? `${qty(r.openingBalance)} ${r.openingBalanceType === "payable" ? "(we owe)" : ""}` : "—" },
    { key: "status", label: "Status", render: (r) => r.isActive ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge> },
    { key: "act", label: "Actions", className: "act w-56 !py-0.5 text-right", render: (r) => <RowActions items={[
      { kind: "link", icon: "eye", title: "View", href: `/contacts/${r.id}` },
      ...(kind === "customer" ? [{ kind: "link", icon: "pos", title: "New sale", href: `/pos?customer=${r.id}`, tone: "green" } as const] : can.purchase ? [{ kind: "link", icon: "truck", title: "New purchase", href: `/purchases/new?supplier=${r.id}`, tone: "green" } as const] : []),
      { kind: "soon", icon: "cash", title: kind === "customer" ? "Receive payment" : "Pay supplier" },
      { kind: "soon", icon: "doc", title: "Statement" },
      { kind: "soon", icon: "share", title: "Share on WhatsApp" },
      ...(can.update ? [{ kind: "link", icon: "pencil", title: "Edit", href: `/contacts/${r.id}/edit` } as const] : []),
      ...(can.deactivate && !r.isDefault ? [r.isActive
        ? { kind: "action", icon: "ban", title: "Deactivate", tone: "red", confirm: { title: "Deactivate contact", message: `Deactivate "${r.displayName}"? They will not appear in pickers; history is kept.`, label: "Deactivate" }, run: async () => { await setContactActive(r.id, false); return { ok: true }; }, done: "Contact deactivated" } as const
        : { kind: "action", icon: "check", title: "Activate", tone: "green", run: async () => { await setContactActive(r.id, true); return { ok: true }; }, done: "Contact activated" } as const] : []),
    ]} /> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/contacts/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} />;
}
