"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import type { contactsPage } from "@/lib/services/list-actions";
import { RowActions } from "@/components/ui/RowActions";
import { setContactActive } from "@/lib/services/contacts";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";

type Row = Awaited<ReturnType<typeof contactsPage>>["rows"][number];
type Can = { update: boolean; deactivate: boolean; purchase: boolean; pay: boolean; ledger: boolean; share: boolean };

export function ContactTable({ initial, loadMore, sort, sortLink, empty, kind, can, sym }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; empty: React.ReactNode; kind: "customer" | "supplier"; can: Can; sym: string }) {
  const side = kind === "supplier" ? "supplier" : "customer";
  const cols: Col<Row>[] = [
    { key: "n", label: "#", align: "right", className: "w-10", render: (_r, i) => <span className="text-ink-soft">{i + 1}</span> },
    { key: "code", label: "Code", sort: "code", render: (r) => <span className="font-mono text-[12px]">{r.code}</span> },
    { key: "name", label: "Name", sort: "name", render: (r) => <><Link prefetch={false} href={`/contacts/${r.id}?as=${side}`} className="font-medium text-brand hover:underline">{r.displayName}</Link>{r.isDefault && <> <Badge tone="blue">walk-in</Badge></>}{r.entityType === "business" && r.businessName && r.businessName !== r.displayName && <div className="text-[11px] text-ink-soft">{r.businessName}</div>}</> },
    { key: "mobile", label: "Mobile", sort: "mobile", render: (r) => <span className="tabular-nums">{r.mobile}</span> },
    { key: "gst", label: "GSTIN", render: (r) => <span className="font-mono text-[12px]">{r.taxNumber ?? "—"}</span> },
    ...(kind === "customer" ? [{ key: "group", label: "Group", render: (r: Row) => r.group ?? <span className="text-ink-soft">—</span> } as Col<Row>] : []),
    { key: "type", label: "Type", render: (r) => r.kind === "both" ? <Badge tone="amber">both</Badge> : <Badge>{r.kind}</Badge> },
    // positive = they owe us (customer) / we owe them (supplier); negative = advance / credit held
    { key: "due", label: kind === "customer" ? "Due" : "We owe", sort: "due", align: "right", render: (r) => {
      const b = Number(r.balance);
      if (Math.abs(b) <= 0.005) return <span className="text-ink-soft">—</span>;
      if (b < 0) return <span className="tabular-nums text-green-700" title={kind === "customer" ? "Advance / credit on account" : "They owe us"}>{fmt(-b, sym)} cr</span>;
      return <span className={`font-semibold tabular-nums ${r.overdue ? "text-red-700" : "text-amber-700"}`}>{fmt(b, sym)}{r.overdue && <> <Badge tone="red">overdue</Badge></>}</span>;
    } },
    { key: "limit", label: "Credit limit", align: "right", render: (r) => r.creditLimit ? <span className="tabular-nums">{fmt(r.creditLimit, sym)}</span> : <span className="text-ink-soft">—</span> },
    { key: "activity", label: "Last activity", sort: "activity", render: (r) => r.lastActivity ? <span className="tabular-nums">{fmtDate(r.lastActivity)}</span> : <span className="text-ink-soft">—</span> },
    { key: "status", label: "Status", render: (r) => r.isActive ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge> },
    { key: "created", label: "Added on", sort: "created", render: (r) => <span className="tabular-nums text-ink-soft">{r.createdAt ? fmtDate(r.createdAt) : ""}</span> },
    { key: "act", label: "Actions", className: "act w-56 !py-0.5 text-right", render: (r) => <RowActions items={[
      { kind: "link", icon: "eye", title: "View", href: `/contacts/${r.id}?as=${side}` },
      ...(kind === "customer" ? [{ kind: "link", icon: "pos", title: "New sale", href: `/pos?customer=${r.id}`, tone: "green" } as const] : can.purchase ? [{ kind: "link", icon: "truck", title: "New purchase", href: `/purchases/new?supplier=${r.id}`, tone: "green" } as const] : []),
      ...(can.pay && !r.isDefault ? [{ kind: "link", icon: "cash", title: kind === "customer" ? "Receive payment" : "Pay supplier", href: `/contacts/${r.id}?as=${side}&pay=1` } as const] : []),
      ...(can.ledger ? [{ kind: "link", icon: "doc", title: "Statement", href: `/contacts/${r.id}?as=${side}&tab=statement` } as const] : []),
      ...(can.share && !r.isDefault ? [{ kind: "link", icon: "share", title: "Share on WhatsApp", href: `/contacts/${r.id}?as=${side}&tab=statement#share` } as const] : []),
      ...(can.update ? [{ kind: "link", icon: "pencil", title: "Edit", href: `/contacts/${r.id}/edit` } as const] : []),
      ...(can.deactivate && !r.isDefault ? [r.isActive
        ? { kind: "action", icon: "ban", title: "Deactivate", tone: "red", confirm: { title: "Deactivate contact", message: `Deactivate "${r.displayName}"? They will not appear in pickers; history is kept.`, label: "Deactivate" }, run: async () => { await setContactActive(r.id, false); return { ok: true }; }, done: "Contact deactivated" } as const
        : { kind: "action", icon: "check", title: "Activate", tone: "green", run: async () => { await setContactActive(r.id, true); return { ok: true }; }, done: "Contact activated" } as const] : []),
    ]} /> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/contacts/${r.id}?as=${side}`} sort={sort} sortLink={sortLink} empty={empty} />;
}
