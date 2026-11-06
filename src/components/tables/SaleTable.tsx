"use client";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { openSalePrint } from "@/lib/print-sale";
import { useRouter } from "next/navigation";
import { Badge, Button, LinkButton } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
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
import type { salesPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof salesPage>>["rows"][number];
type Can = { pay: boolean; edit: boolean; editFinal: boolean; ret: boolean; deleteDraft: boolean; cancel: boolean; merge?: boolean };

const SM = "!h-9 !px-3 !text-[13.5px]";
const due = (r: Row) => Number(r.grandTotal) - Number(r.paidTotal);

/**
 * Sales bills list. Every row: Print, WhatsApp and (while something is due) Take payment as word buttons; the rest
 * (open, edit, return, cancel, delete draft) under "···". Tick boxes merge one customer's billed bills into one.
 */
export function SaleTable({ initial, loadMore, sort, sortLink, sym, businessName, empty, can, payment }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; sym: string; businessName: string; empty: React.ReactNode; can: Can; payment?: { methods: PaymentMethodOption[]; accounts: PaymentAccountOption[] } }) {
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
    try { await deleteDraftAction(r.id); setDeleteRow(null); toast("Draft deleted"); router.refresh(); }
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
      ...(final && can.cancel ? [{ label: "Cancel bill", icon: "ban", danger: true, onClick: () => setCancelRow(r) }] : []),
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
    { key: "no", label: "Bill", sort: "date", mobile: "sub", card: (r) => <span className="tabular-nums">{r.docNo ?? `Draft #${r.id}`} · {fmtDateTime(r.docDate)}</span>, render: (r) => <BillCell r={r} /> },
    { key: "cust", label: "Customer", sort: "customer", mobile: "title", card: (r) => <>{r.walkIn || !r.customer ? "Walk-in customer" : r.customer}</>, render: (r) => <CustomerCell r={r} /> },
    { key: "items", label: "Items", mobile: "hide", render: (r) => <span className="whitespace-nowrap text-ink-soft">{r.lineCount != null ? `${Number(r.lineCount)} item${Number(r.lineCount) === 1 ? "" : "s"}` : "—"}</span> },
    { key: "pay", label: "Payment", mobile: "badge", card: (r) => <PaymentStatus r={r} sym={sym} short />, render: (r) => <PaymentStatus r={r} sym={sym} /> },
    { key: "total", label: "Amount", sort: "total", align: "right", mobile: "value", render: (r) => <span className="amt">{fmt(r.grandTotal, sym)}</span> },
    { key: "act", label: "Actions", className: "w-px !py-1 text-right", render: (r) => {
      const final = r.status === "final", draft = r.status === "draft";
      return (
        <span className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
          {final && <Button type="button" variant="secondary" className={SM} onClick={() => openSalePrint(r.id, r.subType === "pos" ? "receipt" : "a4")}><Icon name="print" className="h-4 w-4" />Print</Button>}
          {final && <Button type="button" variant="secondary" className={SM} onClick={() => setShareRow(r)}><Icon name="whatsapp" className="h-4 w-4" />WhatsApp</Button>}
          {final && due(r) > 0.005 && can.pay && payment && <Button type="button" variant="money" className={SM} onClick={() => setPayRow(r)}><Icon name="coins" className="h-4 w-4" />Take payment</Button>}
          {draft && can.edit && <LinkButton href={`/sales/${r.id}/edit`} variant="secondary" className={SM}><Icon name="pencil" className="h-4 w-4" />Continue</LinkButton>}
          <MoreMenu items={menu(r)} />
        </span>
      );
    } },
  ];
  return (<>
    <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/sales/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} selected={(r) => picked.has(r.id)} />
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
      <SalePaySheet id={payRow.id} docNo={payRow.docNo} due={due(payRow)} methods={payment.methods} accounts={payment.accounts} sym={sym}
        customer={payRow.customer ? { name: payRow.customer, mobile: payRow.mobile } : null}
        onClose={() => setPayRow(null)} onDone={() => { setPayRow(null); router.refresh(); }} />
    )}
    {shareRow && (
      <ShareInvoiceModal inv={{ publicId: shareRow.publicId, docNo: shareRow.docNo, customer: shareRow.customer, mobile: shareRow.mobile, total: shareRow.grandTotal, due: due(shareRow) }}
        sym={sym} businessName={businessName} onClose={() => setShareRow(null)} />
    )}
    {cancelRow && <CancelSaleDialog id={cancelRow.id} sym={sym} onClose={() => setCancelRow(null)} onDone={() => { setCancelRow(null); router.refresh(); }} />}
    <ConfirmDialog open={!!deleteRow} title="Delete draft" message={deleteRow ? `Delete draft #${deleteRow.id}${deleteRow.customer ? ` for ${deleteRow.customer}` : ""}? Nothing was posted, so no stock or money changes.` : ""}
      confirmLabel="Delete draft" pending={deleting} onCancel={() => setDeleteRow(null)} onConfirm={deleteDraft} />
  </>);
}

/** Number (bold) with the channel icon; when it was made and by whom underneath. */
function BillCell({ r }: { r: Row }) {
  const who = [r.by && `by ${r.by}`, r.location].filter(Boolean).join(", ");
  return (
    <div className="min-w-0 leading-tight">
      <div className="flex items-center gap-1.5">
        <Link prefetch={false} href={`/sales/${r.id}`} className="whitespace-nowrap font-semibold text-ink hover:text-brand">{r.docNo ?? `Draft #${r.id}`}</Link>
        <ChannelIcon channel={r.laneId ? "lanes" : r.subType === "pos" ? "pos" : "invoice"} />
      </div>
      <div className="mt-0.5 whitespace-nowrap text-[12px] tabular-nums text-ink-soft">{fmtDateTime(r.docDate)}</div>
      {who && <div className="whitespace-nowrap text-[11.5px] text-ink-soft">{who}</div>}
    </div>
  );
}

/** Avatar (initials, or a person for a walk-in) with the name and mobile beside it. */
function CustomerCell({ r }: { r: Row }) {
  const walkIn = r.walkIn || !r.customer;
  const phone = r.mobile && r.mobile !== "0000000000" ? r.mobile : null;
  const initials = (r.customer ?? "").split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[12px] font-bold ${walkIn ? "bg-zebra text-ink-soft" : "bg-brand-soft text-brand"}`} aria-hidden>
        {walkIn ? <Icon name="user" className="h-4 w-4" /> : initials}
      </span>
      <div className="min-w-0 leading-tight">
        <div className="truncate font-medium">{walkIn ? "Walk-in customer" : r.customer}</div>
        {phone ? <a href={`tel:${phone}`} className="text-[12px] tabular-nums text-ink-soft hover:text-brand">{phone}</a> : <span className="text-[12px] text-ink-soft">No phone</span>}
      </div>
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
    <div className="leading-tight">
      {badge}
      {under && !short && <div className="mt-1 whitespace-nowrap text-[12px] tabular-nums text-ink-soft">{under}</div>}
    </div>
  );
}

type MenuItem = { label: string; icon: string; href?: string; onClick?: () => void; danger?: boolean };

/** "···" dropdown for the less common row actions. Closes on a click outside, Esc, or after picking an item. */
function MoreMenu({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const click = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", click); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", click); document.removeEventListener("keydown", key); };
  }, [open]);
  if (!items.length) return null;
  const item = "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[14px] whitespace-nowrap";
  return (
    // stop the click so the row's "open the bill" handler does not fire for the menu's own padding
    <span ref={ref} className="relative inline-flex" onClick={(e) => e.stopPropagation()}>
      <button type="button" aria-label="More actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-white text-ink hover:border-[#b9c6d8] hover:bg-zebra ${open ? "bg-zebra" : ""}`}>
        <Icon name="more" className="h-4 w-4" />
      </button>
      {open && (
        <div role="menu" className="menu menu-right !min-w-44 !rounded-lg text-ink" onClick={() => setOpen(false)}>
          {items.map((it) => it.href
            ? <Link key={it.label} role="menuitem" prefetch={false} href={it.href} className={`${item} ${it.danger ? "!text-stop hover:!bg-stop-soft" : "!text-ink hover:!bg-brand-soft hover:!text-accent-2"} !justify-start !gap-2`}><Icon name={it.icon} className="h-4 w-4 text-ink-soft" />{it.label}</Link>
            : <button key={it.label} role="menuitem" type="button" onClick={it.onClick} className={`${item} ${it.danger ? "text-stop hover:bg-stop-soft" : "text-ink hover:bg-brand-soft hover:text-accent-2"}`}><Icon name={it.icon} className={`h-4 w-4 ${it.danger ? "" : "text-ink-soft"}`} />{it.label}</button>)}
        </div>
      )}
    </span>
  );
}
