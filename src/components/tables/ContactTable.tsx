"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import type { contactsPage } from "@/lib/services/list-actions";
import { RowActions } from "@/components/ui/RowActions";
import { setContactActive } from "@/lib/services/contacts";
import { fmt } from "@/components/documents/money";
import { fmtDateShort } from "@/lib/format";
import { BalanceCell } from "@/components/documents/ListCells";
import type { PaymentAccountOption, PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { ContactPaySheet, ShareStatement } from "@/components/contacts/LedgerPanel";
import { Modal } from "@/components/ui/Modal";

type Row = Awaited<ReturnType<typeof contactsPage>>["rows"][number];
type Can = { update: boolean; deactivate: boolean; purchase: boolean; pay: boolean; ledger: boolean; share: boolean };

/**
 * Pay and Share open right here in a modal: the payment sheet collects from a customer or pays a supplier (cash / UPI /
 * split, part payment, date). `payment` = methods + accounts; without it the pay action falls back to the contact page.
 */
export function ContactTable({ initial, loadMore, sort, sortLink, empty, kind, can, sym, businessName, payment }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; empty: React.ReactNode; kind: "customer" | "supplier"; can: Can; sym: string; businessName: string; payment?: { methods: PaymentMethodOption[]; accounts: PaymentAccountOption[] } }) {
  const side = kind === "supplier" ? "supplier" : "customer";
  const [payRow, setPayRow] = useState<Row | null>(null);
  const [shareWith, setShareWith] = useState<Row | null>(null);
  const router = useRouter();
  const cols: Col<Row>[] = [
    { key: "name", label: kind === "customer" ? "Customer" : "Supplier", sort: "name", render: (r) => {
      const phone = r.mobile && r.mobile !== "0000000000" ? r.mobile : null;
      const sub = r.entityType === "business" && r.businessName && r.businessName !== r.displayName ? r.businessName : null;
      return (<div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <Link prefetch={false} href={`/contacts/${r.id}?as=${side}`} className="font-medium text-brand hover:underline">{r.displayName}</Link>
          {r.isDefault && <Badge tone="blue">walk-in</Badge>}
          {r.kind === "both" && <Badge tone="amber">customer & supplier</Badge>}
          {!r.isActive && <Badge tone="red">inactive</Badge>}
        </div>
        <div className="text-[11.5px] text-ink-soft">
          {phone && <a href={`tel:${phone}`} className="tabular-nums hover:text-brand">{phone}</a>}
          {[phone ? null : "no mobile", sub, r.code].filter(Boolean).map((x, i) => <span key={i}>{phone || i > 0 ? " · " : ""}{x}</span>)}
        </div>
      </div>);
    } },
    { key: "info", label: kind === "customer" ? "Group / GSTIN" : "GSTIN", render: (r) => (<>
      {kind === "customer" && <div className="text-[12.5px]">{r.group ?? <span className="text-ink-soft">—</span>}</div>}
      {r.taxNumber ? <div className="font-mono text-[11.5px] text-ink-soft">{r.taxNumber}</div> : kind === "supplier" ? <span className="text-ink-soft">—</span> : null}
    </>) },
    // positive = they owe us (customer) / we owe them (supplier); negative = advance / credit held
    { key: "due", label: "Balance", sort: "due", align: "right", render: (r) => <BalanceCell balance={r.balance} overdue={r.overdue} side={side} sym={sym} limit={kind === "customer" ? r.creditLimit : null} /> },
    { key: "activity", label: "Last activity", sort: "activity", render: (r) => (<>
      <div className="whitespace-nowrap text-[12.5px] tabular-nums">{r.lastActivity ? fmtDateShort(r.lastActivity) : <span className="text-ink-soft">no bills yet</span>}</div>
      {r.createdAt && <div className="whitespace-nowrap text-[11px] tabular-nums text-ink-soft">added {fmtDateShort(r.createdAt)}</div>}
    </>) },
    { key: "act", label: "Actions", className: "act w-56 !py-0.5 text-right", render: (r) => <RowActions items={[
      { kind: "link", icon: "eye", title: "View", href: `/contacts/${r.id}?as=${side}` },
      ...(kind === "customer" ? [{ kind: "link", icon: "pos", title: "New sale", href: `/pos?customer=${r.id}`, tone: "green" } as const] : can.purchase ? [{ kind: "link", icon: "truck", title: "New purchase", href: `/purchases/new?supplier=${r.id}`, tone: "green" } as const] : []),
      ...(can.pay && !r.isDefault ? [payment
        ? { kind: "button", icon: "cash", title: kind === "customer" ? "Collect payment" : "Pay supplier", tone: "green", onClick: () => setPayRow(r) } as const
        : { kind: "link", icon: "cash", title: kind === "customer" ? "Receive payment" : "Pay supplier", href: `/contacts/${r.id}?as=${side}&pay=1` } as const] : []),
      ...(can.ledger ? [{ kind: "link", icon: "doc", title: "Statement", href: `/contacts/${r.id}?as=${side}&tab=statement` } as const] : []),
      ...(can.share && !r.isDefault ? [{ kind: "button", icon: "share", title: "Share statement", onClick: () => setShareWith(r) } as const] : []),
      ...(can.update ? [{ kind: "link", icon: "pencil", title: "Edit", href: `/contacts/${r.id}/edit` } as const] : []),
      ...(can.deactivate && !r.isDefault ? [r.isActive
        ? { kind: "action", icon: "ban", title: "Deactivate", tone: "red", confirm: { title: "Deactivate contact", message: `Deactivate "${r.displayName}"? They will not appear in pickers; history is kept.`, label: "Deactivate" }, run: async () => { await setContactActive(r.id, false); return { ok: true }; }, done: "Contact deactivated" } as const
        : { kind: "action", icon: "check", title: "Activate", tone: "green", run: async () => { await setContactActive(r.id, true); return { ok: true }; }, done: "Contact activated" } as const] : []),
    ]} /> },
  ];
  return (<>
    <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/contacts/${r.id}?as=${side}`} sort={sort} sortLink={sortLink} empty={empty} />
    {/* Modals sit outside the table on purpose: a click inside a row opens the contact (AppShell row handler). */}
    {payRow && payment && (
      <ContactPaySheet contactId={payRow.id} name={payRow.displayName} kind={side} due={Number(payRow.balance)} methods={payment.methods} accounts={payment.accounts} sym={sym}
        onClose={() => setPayRow(null)} onDone={() => { setPayRow(null); router.refresh(); }} />
    )}
    {shareWith && (
      <Modal title={`Share statement — ${shareWith.displayName}`} onClose={() => setShareWith(null)}>
        <p className="mb-2 text-[12.5px] text-ink-soft">A read-only link the {side} can open any time — no login needed. Shows their statement and current balance.</p>
        <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border border-line-soft bg-zebra px-3 py-2 text-[12.5px]">
          <dt className="text-ink-soft">Mobile</dt><dd className="tabular-nums">{shareWith.mobile ?? <span className="text-amber-700">none — WhatsApp will ask who to send to</span>}</dd>
          <dt className="text-ink-soft">{kind === "customer" ? "Balance due" : "We owe"}</dt><dd className="font-semibold tabular-nums">{fmt(Math.max(Number(shareWith.balance), 0), sym)}</dd>
          {shareWith.whatsappOptOut && <><dt className="text-ink-soft">WhatsApp</dt><dd className="text-amber-700">opted out of messages</dd></>}
        </dl>
        <ShareStatement contactId={shareWith.id} name={shareWith.displayName} mobile={shareWith.mobile} token={shareWith.publicToken} due={String(shareWith.balance)} sym={sym} businessName={businessName} />
        <div className="mt-3 border-t border-line-soft pt-2 text-[12px]"><Link prefetch={false} href={`/contacts/${shareWith.id}?as=${side}&tab=statement`} className="text-brand hover:underline">Open full statement →</Link></div>
      </Modal>
    )}
  </>);
}
