"use client";
import { payChoices } from "@/lib/payments/branch-accounts";
import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";
import { openSalePrint } from "@/lib/print-sale";
import { useRouter } from "next/navigation";
import { Badge, Button, LinkButton } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { PhoneCard } from "@/components/ui/PhoneCard";
import type { RowAction } from "@/components/ui/RowActions";
import { MoreMenu, asAction, type MenuItem } from "@/components/ui/RowMenu";
import { toast } from "@/components/ui/toast";
import { CancelSaleDialog, SalePaySheet } from "@/components/sales/SaleActions";
import { ShareInvoiceModal } from "@/components/sales/ShareInvoice";
import { MergeSelectedDialog } from "@/components/sales/MergeInvoices";
import { deleteDraftAction } from "@/lib/services/sales";
import type { PaymentAccountOption, PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { ChannelIcon } from "@/components/documents/ListCells";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { salesPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof salesPage>>["rows"][number];
type Can = { print?: boolean; share?: boolean; pay: boolean; edit: boolean; editFinal: boolean; ret: boolean; deleteDraft: boolean; cancel: boolean; merge?: boolean };

const SM = "!h-8 !px-2.5 !text-[13px]";
/** The row key shown on the button of the row the cursor is on (InfiniteTable keys). */
const K = ({ k }: { k: string }) => <span className="row-kbd kbd ml-0.5">{k}</span>;
const due = (r: Row) => Number(r.grandTotal) - Number(r.paidTotal);

/**
 * Sales bills list. Every row: Print, WhatsApp and (while something is due) Take payment as word buttons; the rest
 * (open, edit, return, cancel, delete draft) under "···". Tick boxes merge one customer's billed bills into one.
 */
export function SaleTable({ initial, loadMore, sort, sortLink, sym, businessName, empty, can, payment }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; sym: string; businessName: string; empty: React.ReactNode; can: Can; payment?: { methods: PaymentMethodOption[]; accounts: PaymentAccountOption[] } }) {
  const tz = useTimeZone();
  const [payRow, setPayRow] = useState<Row | null>(null); const [shareRow, setShareRow] = useState<Row | null>(null); const [cancelRow, setCancelRow] = useState<Row | null>(null); const [deleteRow, setDeleteRow] = useState<Row | null>(null);
  const [deleting, startDelete] = useTransition(); const router = useRouter();
  // Merge tick boxes: one customer's billed bills at one location / trip (the server re-checks returns, delivery, dates).
  const [picked, setPicked] = useState<Map<number, Row>>(new Map());
  const [merging, setMerging] = useState(false);
  const first = picked.values().next().value as Row | undefined;
  const whyNot = (r: Row): string | null => {
    if (r.status !== "final") return "Only billed bills can be merged";
    if (r.walkIn || !r.contactId) return "Walk-in bill. Set the customer on it first";
    if (first && !picked.has(r.id)) {
      if (r.contactId !== first.contactId) return `Different customer. You picked ${first.customer ?? "another customer"}'s bills`;
      if (r.locationId !== first.locationId) return "Billed at another location";
      if ((r.tripId ?? null) !== (first.tripId ?? null)) return "Billed on a different trip";
    }
    return null;
  };
  const togglePick = (r: Row) => setPicked((m) => { const n = new Map(m); if (n.has(r.id)) n.delete(r.id); else n.set(r.id, r); return n; });
  const deleteDraft = () => startDelete(async () => {
    const r = deleteRow; if (!r) return;
    try { const { ok } = await deleteDraftAction(r.id); setDeleteRow(null); toast(ok ? "Draft deleted" : "This draft was already billed or deleted", ok ? "success" : "info"); router.refresh(); }
    catch (e) { toast((e as Error).message || "Could not delete the draft", "error"); }
  });
  /** What goes under "···" for a row (the word buttons beside it cover print, share and payment). */
  const menu = (r: Row): MenuItem[] => {
    const final = r.status === "final", draft = r.status === "draft";
    return [
      { label: "Open", icon: "eye", href: `/sales/${r.id}` },
      ...(draft && can.edit ? [{ label: "Edit draft", icon: "pencil", href: `/sales/${r.id}/edit` }] : []),
      ...(final && r.editable && can.editFinal ? [{ label: "Edit bill", icon: "pencil", href: `/sales/${r.id}/edit` }] : []),
      ...(final && r.returnable && can.ret ? [{ label: "Return items", icon: "returns", href: `/sales/${r.id}/return` }] : []),
      ...(final && r.cancellable && can.cancel ? [{ label: "Delete bill", icon: "trash", danger: true, onClick: () => setCancelRow(r) }] : []),
      ...(draft && can.deleteDraft ? [{ label: "Delete draft", icon: "trash", danger: true, onClick: () => setDeleteRow(r) }] : []),
    ];
  };
  const pickCol: Col<Row>[] = can.merge ? [{ key: "pick", label: <span className="sr-only">Select to merge</span>, className: "w-8 !pr-0", render: (r) => {
    const why = whyNot(r);
    return <input type="checkbox" checked={picked.has(r.id)} disabled={!!why && !picked.has(r.id)} onChange={() => togglePick(r)} title={why ?? "Select to merge"}
      aria-label={`Select ${r.docNo ?? r.id} to merge`} className="h-4 w-4 cursor-pointer accent-[var(--brand)] disabled:cursor-not-allowed disabled:opacity-30" />;
  } }] : [];
  const cols: Col<Row>[] = [
    ...pickCol,
    { key: "no", label: "Bill", sort: "date", mobile: "sub", card: (r) => <span className="tabular-nums">{r.docNo ?? `Draft #${r.id}`} · {fmtDateTime(r.docDate, tz)}</span>, render: (r) => <BillCell r={r} /> },
    { key: "cust", label: "Customer", sort: "customer", mobile: "title", card: (r) => <>{r.walkIn || !r.customer ? "Walk-in customer" : r.customer}</>, render: (r) => <CustomerCell r={r} /> },
    { key: "items", label: "Items", mobile: "hide", render: (r) => <span className="whitespace-nowrap text-ink-soft">{r.lineCount != null ? `${Number(r.lineCount)} item${Number(r.lineCount) === 1 ? "" : "s"}` : "—"}</span> },
    { key: "pay", label: "Payment", mobile: "badge", card: (r) => <PaymentStatus r={r} sym={sym} short />, render: (r) => <PaymentStatus r={r} sym={sym} /> },
    { key: "total", label: "Amount", sort: "total", align: "right", mobile: "value", render: (r) => <span className={r.status === "cancelled" ? "tabular-nums text-ink-soft line-through" : "amt"} title={r.status === "cancelled" ? "Cancelled: not money taken" : undefined}>{fmt(r.grandTotal, sym)}</span> },
    { key: "act", label: "Actions", className: "w-px !py-1 text-right", render: (r) => {
      const final = r.status === "final", draft = r.status === "draft";
      return (
        <span className="row-acts inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
          {final && can.print !== false && <Button type="button" variant="secondary" className={SM} data-row-key="p" onClick={() => openSalePrint(r.id, r.subType === "pos" ? "receipt" : "a4")}><Icon name="print" className="h-4 w-4" />Print<K k="P" /></Button>}
          {final && can.share !== false && <Button type="button" variant="secondary" className={SM} data-row-key="w" onClick={() => setShareRow(r)}><Icon name="whatsapp" className="h-4 w-4" />WhatsApp<K k="W" /></Button>}
          {final && due(r) > 0.005 && can.pay && payment && <Button type="button" variant="money" className={SM} data-row-key="t" onClick={() => setPayRow(r)}><Icon name="coins" className="h-4 w-4" />Take payment<K k="T" /></Button>}
          {draft && can.edit && <LinkButton href={`/sales/${r.id}/edit`} variant="secondary" className={SM} data-row-key="e"><Icon name="pencil" className="h-4 w-4" />Continue<K k="E" /></LinkButton>}
          {/* billed: Edit / Delete only inside Settings › Business "Edit / delete bills for (days)" and never once sent to ZATCA / IRN / the ASP */}
          {final && r.editable && can.editFinal && <LinkButton href={`/sales/${r.id}/edit`} variant="secondary" className={SM} title="Edit bill" aria-label={`Edit bill ${r.docNo ?? r.id}`}><Icon name="pencil" className="h-4 w-4" /></LinkButton>}
          {final && r.cancellable && can.cancel && <Button type="button" variant="secondary" className={`${SM} !text-red-700`} onClick={() => setCancelRow(r)} title="Delete bill — stock goes back; the number stays, marked cancelled" aria-label={`Delete bill ${r.docNo ?? r.id}`}><Icon name="trash" className="h-4 w-4" /></Button>}
          <MoreMenu items={menu(r)} />
        </span>
      );
    } },
  ];
  // Phones: the card and its one line of buttons; what doesn't fit is under More.
  const card = (r: Row) => {
    const final = r.status === "final", draft = r.status === "draft", owed = final ? due(r) : 0;
    const acts: RowAction[] = [
      ...(owed > 0.005 && can.pay && payment ? [{ kind: "button", icon: "coins", title: "Take payment", tone: "green", onClick: () => setPayRow(r) } as const] : []),
      ...(draft && can.edit ? [{ kind: "link", icon: "pencil", title: "Edit draft", short: "Edit", href: `/sales/${r.id}/edit` } as const] : []),
      ...(draft && can.deleteDraft ? [{ kind: "button", icon: "trash", title: "Delete draft", short: "Delete", tone: "red", onClick: () => setDeleteRow(r) } as const] : []),
      ...(final && can.share !== false ? [{ kind: "button", icon: "whatsapp", title: "WhatsApp", onClick: () => setShareRow(r) } as const] : []),
      ...(final && can.print !== false ? [{ kind: "button", icon: "print", title: "Print", onClick: () => openSalePrint(r.id, r.subType === "pos" ? "receipt" : "a4") } as const] : []),
      ...(final && r.returnable && can.ret ? [{ kind: "link", icon: "returns", title: "Return items", short: "Return", href: `/sales/${r.id}/return` } as const] : []),
      ...(final && r.editable && can.editFinal ? [{ kind: "link", icon: "pencil", title: "Edit bill", short: "Edit", href: `/sales/${r.id}/edit` } as const] : []),
      ...(final && r.cancellable && can.cancel ? [{ kind: "button", icon: "trash", title: "Delete bill", short: "Delete", tone: "red", onClick: () => setCancelRow(r) } as const] : []),
    ];
    const used = new Set(["Open", "Edit draft", "Delete draft", "Return items", "Edit bill", "Delete bill"]);
    return <PhoneCard name={r.walkIn || !r.customer ? "Walk-in customer" : r.customer} no={<>{r.docNo ?? `Draft #${r.id}`} · {fmtDateTime(r.docDate, tz)}</>}
      amount={fmt(r.grandTotal, sym)} struck={r.status === "cancelled"} due={owed > 0.005 ? `Due ${fmt(owed, sym)}` : undefined}
      pills={<><PaymentStatus r={r} sym={sym} short />{r.lineCount != null && <span className="text-[13px] text-ink-soft">{Number(r.lineCount)} item{Number(r.lineCount) === 1 ? "" : "s"}</span>}</>}
      acts={acts} more={menu(r).filter((m) => !used.has(m.label)).map(asAction)} />;
  };
  return (<>
    <InfiniteTable mobileCard={card} columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/sales/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} selected={(r) => picked.has(r.id)}
      keys={{ hints: [...(can.print !== false ? [["P", "print"] as [string, string]] : []), ...(can.share !== false ? [["W", "WhatsApp"] as [string, string]] : []), ...(can.pay && payment ? [["T", "take payment"] as [string, string]] : []), ...(can.merge ? [["Space", "tick"] as [string, string]] : [])] }} />
    {picked.size > 0 && (
      <div className="fixed bottom-9 left-1/2 z-40 flex -translate-x-1/2 animate-[pop_.12s_ease-out] items-center gap-3 rounded-xl border border-line bg-white py-2 pr-2 pl-4 shadow-[0_12px_32px_rgba(16,24,40,.22)]">
        <span className="text-[13px]"><b>{picked.size}</b> bill{picked.size > 1 ? "s" : ""} of <span className="font-medium">{first?.customer}</span>, <span className="tabular-nums">{fmt([...picked.values()].reduce((a, r) => a + Number(r.grandTotal), 0), sym)}</span></span>
        <button type="button" onClick={() => setPicked(new Map())} className="rounded-md px-2 py-1 text-[12.5px] text-ink-soft hover:bg-zebra hover:text-ink">Clear</button>
        <button type="button" disabled={picked.size < 2} onClick={() => setMerging(true)} title={picked.size < 2 ? "Tick at least 2 bills of the same customer" : undefined}
          className="rounded-md bg-brand px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-brand-2 disabled:cursor-not-allowed disabled:opacity-50">Merge</button>
      </div>
    )}
    {merging && <MergeSelectedDialog sym={sym} picks={[...picked.values()]} onClose={() => setMerging(false)} onDone={() => { setMerging(false); setPicked(new Map()); router.refresh(); }} />}
    {/* outside the table: a click inside a row opens the bill */}
    {payRow && payment && (
      <SalePaySheet id={payRow.id} docNo={payRow.docNo} due={due(payRow)} {...payChoices(payment.methods, payment.accounts, payRow.locationId)} sym={sym}
        customer={payRow.customer ? { name: payRow.customer, mobile: payRow.mobile } : null}
        onClose={() => setPayRow(null)} onDone={() => { setPayRow(null); router.refresh(); }} />
    )}
    {shareRow && (
      <ShareInvoiceModal inv={{ publicId: shareRow.publicId, docNo: shareRow.docNo, customer: shareRow.customer, mobile: shareRow.mobile, altMobile: shareRow.altMobile, total: shareRow.grandTotal, due: due(shareRow) }}
        sym={sym} businessName={businessName} onClose={() => setShareRow(null)} />
    )}
    {cancelRow && <CancelSaleDialog id={cancelRow.id} sym={sym} onClose={() => setCancelRow(null)} onDone={() => { setCancelRow(null); router.refresh(); }} />}
    <ConfirmDialog open={!!deleteRow} title="Delete draft" message={deleteRow ? `Delete draft #${deleteRow.id}${deleteRow.customer ? ` for ${deleteRow.customer}` : ""}? Nothing was posted, so no stock or money changes.` : ""}
      confirmLabel="Delete draft" pending={deleting} onCancel={() => setDeleteRow(null)} onConfirm={deleteDraft} />
  </>);
}

/** One line: number (bold), the channel icon, when it was made; who made it and where on hover. */
function BillCell({ r }: { r: Row }) {
  const tz = useTimeZone();
  const who = [r.by && `by ${r.by}`, r.agent && `agent ${r.agent}`, r.location].filter(Boolean).join(", ");
  return (
    <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap" title={who || undefined}>
      <Link prefetch={false} href={`/sales/${r.id}`} className="font-semibold text-ink hover:text-brand">{r.docNo ?? `Draft #${r.id}`}</Link>
      <ChannelIcon channel={r.laneId ? "lanes" : r.subType === "pos" ? "pos" : "invoice"} />
      <span className="ml-1 text-[12.5px] tabular-nums text-ink-soft">{fmtDateTime(r.docDate, tz)}</span>
      {r.agent && <span className="max-w-[140px] truncate rounded bg-brand-soft px-1.5 text-[12px] text-brand">{r.agent}</span>}
    </div>
  );
}

/** Avatar (initials, or a person for a walk-in) with the name and mobile beside it. */
function CustomerCell({ r }: { r: Row }) {
  const walkIn = r.walkIn || !r.customer;
  const phone = r.mobile && r.mobile !== "0000000000" ? r.mobile : null;
  const initials = (r.customer ?? "").split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return (
    <div className="flex min-w-0 items-center gap-2 whitespace-nowrap">
      <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10.5px] font-bold ${walkIn ? "bg-zebra text-ink-soft" : "bg-brand-soft text-brand"}`} aria-hidden>
        {walkIn ? <Icon name="user" className="h-3.5 w-3.5" /> : initials}
      </span>
      <span className={`truncate font-medium ${walkIn ? "text-ink-soft" : ""}`}>{walkIn ? "Walk-in customer" : r.customer}</span>
      {phone && <a href={`tel:${phone}`} className="text-[12.5px] tabular-nums text-ink-soft hover:text-brand">{phone}</a>}
    </div>
  );
}

/** Paid / Not paid / Part paid as a pill, with how (methods) or how much is still due underneath. Drafts and cancelled bills show only their state. */
function PaymentStatus({ r, sym, short = false }: { r: Row; sym: string; /** the phone card: the badge only */ short?: boolean }) {
  if (r.status === "cancelled") return <Badge tone="red">{r.mergedInto ? `Merged into ${r.mergedInto}` : "Cancelled"}</Badge>;
  if (r.status === "draft") return <Badge>Kept for later</Badge>;
  const t = Number(r.grandTotal), p = Number(r.paidTotal), left = Math.max(t - p, 0);
  if (t <= 0.005) return <span className="text-ink-soft">—</span>;
  let badge: ReactNode, under: string | null;
  if (left <= 0.005) { badge = <Badge tone="green">Paid</Badge>; under = r.methods ?? null; }
  else if (p <= 0.005) { badge = <Badge tone="red">Not paid</Badge>; under = `${fmt(left, sym)} due`; }
  else { badge = <Badge tone="amber">Part paid</Badge>; under = `${fmt(p, sym)} paid, ${fmt(left, sym)} due`; }
  return (
    <div className="flex items-center gap-1.5 whitespace-nowrap leading-tight">
      {badge}
      {under && !short && <span className="text-[12.5px] tabular-nums text-ink-soft">{under}</span>}
    </div>
  );
}
