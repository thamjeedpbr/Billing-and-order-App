"use client";
import { payChoices } from "@/lib/payments/branch-accounts";
import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { PurchasePaySheet } from "@/components/purchases/PaymentForm";
import { CancelPurchaseDialog } from "@/components/purchases/CancelPurchaseDialog";
import type { PaymentAccountOption, PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { Badge, Button, LinkButton } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { PhoneCard } from "@/components/ui/PhoneCard";
import type { RowAction } from "@/components/ui/RowActions";
import { MoreMenu, type MenuItem } from "@/components/ui/RowMenu";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import { DocCell, PartyCell } from "@/components/documents/ListCells";
import type { purchasesPage } from "@/lib/services/list-actions";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";

type Row = Awaited<ReturnType<typeof purchasesPage>>["rows"][number];
type Can = { edit: boolean; pay: boolean; receive: boolean; ret: boolean; cancel: boolean; /** purchase.revert_receipt: deleting a purchase whose stock is in takes it back out */ revert?: boolean };

const SM = "!h-8 !px-2.5 !text-[13px]";
/** The row key shown on the button of the row the cursor is on (InfiniteTable keys). */
const K = ({ k }: { k: string }) => <span className="row-kbd kbd ml-0.5">{k}</span>;
const dueOf = (r: Row) => Number(r.grandTotal) - Number(r.paidTotal);
/** Where the stock is, in the shop's words (the saved status stays ordered / partially_received / received / cancelled). */
const STOCK: Record<string, { label: string; tone: "neutral" | "green" | "amber" | "red" }> = {
  ordered: { label: "Not here yet", tone: "amber" },
  partially_received: { label: "Part received", tone: "amber" },
  received: { label: "Received", tone: "green" },
  cancelled: { label: "Cancelled", tone: "red" },
};

/**
 * Purchases list, in the same shape as the Sales bills list: the two things done most are word buttons on the row —
 * Receive stock (while it has not all come) and Pay (while something is owed) — and the rest (open, edit, return to
 * supplier, cancel) is under "···". Pay opens the payment sheet right here; Receive goes to the receive screen.
 */
export function PurchaseTable({ initial, loadMore, sort, sortLink, sym, can, payment, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; sym: string; can: Can; payment?: { methods: PaymentMethodOption[]; accounts: PaymentAccountOption[] }; empty: React.ReactNode }) {
  const tz = useTimeZone();
  const [payRow, setPayRow] = useState<Row | null>(null);
  const [cancelRow, setCancelRow] = useState<Row | null>(null);
  const router = useRouter();
  // a received purchase is edited by taking its stock out and in again: that needs revert + receive as well
  const canEditRow = (r: Row) => can.edit && (r.status === "ordered" || (can.revert !== false && can.receive));
  const menu = (r: Row): MenuItem[] => {
    const received = r.status === "received" || r.status === "partially_received";
    return [
      { label: "Open", icon: "eye", href: `/purchases/${r.id}` },
      ...(r.editable && canEditRow(r) ? [{ label: "Edit purchase", icon: "pencil", href: `/purchases/${r.id}/edit` }] : []),
      ...(received && r.returnable && can.ret ? [{ label: "Return to supplier", icon: "returns", href: `/purchases/${r.id}/return` }] : []),
      ...(r.cancellable && can.cancel && (r.status === "ordered" || can.revert !== false) ? [{ label: "Delete purchase", icon: "trash", danger: true, onClick: () => setCancelRow(r) }] : []),
    ];
  };
  const cols: Col<Row>[] = [
    { key: "no", label: "Purchase", sort: "date", mobile: "sub", card: (r) => <span className="tabular-nums">{r.docNo ?? `#${r.id}`}, {fmtDate(r.docDate, tz)}</span>,
      render: (r) => <DocCell inline no={r.docNo ?? `#${r.id}`} href={`/purchases/${r.id}`} date={r.docDate} withTime={false} extra={r.referenceNo ? `Their bill ${r.referenceNo}` : null} /> },
    { key: "supplier", label: "Supplier", sort: "supplier", mobile: "title", card: (r) => <>{r.supplier ?? "No supplier"}</>, render: (r) => <PartyCell inline name={r.supplier} mobile={r.supplierMobile} fallback="No supplier" /> },
    { key: "items", label: "Items", mobile: "hide", render: (r) => <span className="whitespace-nowrap text-ink-soft">{Number(r.lineCount)} item{Number(r.lineCount) === 1 ? "" : "s"}</span> },
    { key: "stock", label: "Stock", mobile: "sub", card: (r) => <>{STOCK[r.status]?.label ?? r.status}</>, render: (r) => {
      const st = STOCK[r.status] ?? { label: r.status, tone: "neutral" as const };
      return (
        <div className="flex items-center gap-1.5 whitespace-nowrap leading-tight">
          <Badge tone={st.tone}>{st.label}</Badge>
          {r.expectedAt && (r.status === "ordered" || r.status === "partially_received") && <span className="text-[12.5px] text-ink-soft">expected {fmtDate(r.expectedAt, tz)}</span>}
        </div>
      );
    } },
    { key: "pay", label: "Payment", mobile: "badge", card: (r) => <PaymentStatus r={r} sym={sym} short />, render: (r) => <PaymentStatus r={r} sym={sym} /> },
    { key: "total", label: "Amount", sort: "total", align: "right", mobile: "value", render: (r) => <span className={r.status === "cancelled" ? "tabular-nums text-ink-soft line-through" : "amt"} title={r.status === "cancelled" ? "Cancelled: nothing owed" : undefined}>{fmt(r.grandTotal, sym)}</span> },
    { key: "act", label: "Actions", className: "w-px !py-1 text-right", render: (r) => {
      const open = r.status === "ordered" || r.status === "partially_received";
      return (
        <span className="row-acts inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
          {open && can.receive && <LinkButton href={`/purchases/${r.id}/receive`} variant="money" className={SM} data-row-key="r"><Icon name="check" className="h-4 w-4" />Receive stock<K k="R" /></LinkButton>}
          {r.status !== "cancelled" && dueOf(r) > 0.005 && can.pay && payment && <Button type="button" variant={open && can.receive ? "secondary" : "money"} className={SM} data-row-key="p" onClick={() => setPayRow(r)}><Icon name="coins" className="h-4 w-4" />Pay<K k="P" /></Button>}
          {r.editable && canEditRow(r) && <LinkButton href={`/purchases/${r.id}/edit`} variant="secondary" className={SM} title="Edit purchase" aria-label={`Edit purchase ${r.docNo ?? r.id}`}><Icon name="pencil" className="h-4 w-4" /></LinkButton>}
          {/* once stock is in: only inside Settings › Business "Edit / delete bills for (days)" */}
          {r.cancellable && can.cancel && (r.status === "ordered" || can.revert !== false) && <Button type="button" variant="secondary" className={`${SM} !text-red-700`} onClick={() => setCancelRow(r)} title="Delete purchase — received stock comes out; the number stays, marked cancelled" aria-label={`Delete purchase ${r.docNo ?? r.id}`}><Icon name="trash" className="h-4 w-4" /></Button>}
          <MoreMenu items={menu(r)} />
        </span>
      );
    } },
  ];
  const card = (r: Row) => {
    const ordered = r.status === "ordered", open = ordered || r.status === "partially_received", received = r.status === "received" || r.status === "partially_received";
    const owed = r.status === "cancelled" ? 0 : dueOf(r), st = STOCK[r.status] ?? { label: r.status, tone: "neutral" as const };
    const acts: RowAction[] = [
      { kind: "link", icon: "eye", title: "View", href: `/purchases/${r.id}` },
      ...(open && can.receive ? [{ kind: "link", icon: "check", title: "Receive stock", short: "Receive", href: `/purchases/${r.id}/receive` } as const] : []),
      ...(owed > 0.005 && can.pay && payment ? [{ kind: "button", icon: "coins", title: "Pay", tone: "green", onClick: () => setPayRow(r) } as const] : []),
      ...(r.editable && canEditRow(r) ? [{ kind: "link", icon: "pencil", title: "Edit", href: `/purchases/${r.id}/edit` } as const] : []),
      ...(received && r.returnable && can.ret ? [{ kind: "link", icon: "returns", title: "Return to supplier", short: "Return", href: `/purchases/${r.id}/return` } as const] : []),
      ...(r.cancellable && can.cancel && (r.status === "ordered" || can.revert !== false) ? [{ kind: "button", icon: "trash", title: "Delete purchase", short: "Delete", tone: "red", onClick: () => setCancelRow(r) } as const] : []),
    ];
    return <PhoneCard name={r.supplier ?? "No supplier"} no={<>{r.docNo ?? `#${r.id}`} · {fmtDate(r.docDate, tz)}</>} amount={fmt(r.grandTotal, sym)} struck={r.status === "cancelled"}
      due={owed > 0.005 ? `Due ${fmt(owed, sym)}` : undefined} lines={[r.expectedAt && open ? `Expected ${fmtDate(r.expectedAt, tz)}` : null]}
      pills={<>{r.status !== "cancelled" && <Badge tone={st.tone}>{st.label}</Badge>}<PaymentStatus r={r} sym={sym} short /></>} acts={acts} />;
  };
  return (<>
    <InfiniteTable mobileCard={card} columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/purchases/${r.id}`} sort={sort} sortLink={sortLink} empty={empty}
      keys={{ hints: [...(can.receive ? [["R", "receive stock"] as [string, string]] : []), ...(can.pay && payment ? [["P", "pay"] as [string, string]] : [])] }} />
    {/* outside the table: a click inside a row opens the purchase */}
    {payRow && payment && (
      <PurchasePaySheet id={payRow.id} docNo={payRow.docNo} supplier={payRow.supplier} supplierId={payRow.contactId} due={dueOf(payRow)} {...payChoices(payment.methods, payment.accounts, payRow.locationId)} sym={sym}
        onClose={() => setPayRow(null)} onDone={() => { setPayRow(null); router.refresh(); }} />
    )}
    {cancelRow && <CancelPurchaseDialog id={cancelRow.id} sym={sym} onClose={() => setCancelRow(null)} onDone={() => { setCancelRow(null); router.refresh(); }} />}
  </>);
}

/** Paid / Not paid / Part paid as a pill, with what is still to pay underneath. A cancelled purchase shows only that. */
function PaymentStatus({ r, sym, short = false }: { r: Row; sym: string; /** the phone card: the badge only */ short?: boolean }) {
  if (r.status === "cancelled") return short ? <Badge tone="red">Cancelled</Badge> : <span className="text-ink-soft">None</span>;
  const t = Number(r.grandTotal), p = Number(r.paidTotal), left = Math.max(t - p, 0);
  if (t <= 0.005) return <span className="text-ink-soft">None</span>;
  let badge: ReactNode, under: string | null;
  if (left <= 0.005) { badge = <Badge tone="green">Paid</Badge>; under = null; }
  else if (p <= 0.005) { badge = <Badge tone="red">Not paid</Badge>; under = `${fmt(left, sym)} to pay`; }
  else { badge = <Badge tone="amber">Part paid</Badge>; under = `${fmt(p, sym)} paid, ${fmt(left, sym)} to pay`; }
  return (
    <div className="flex items-center gap-1.5 whitespace-nowrap leading-tight">
      {badge}
      {under && !short && <span className="text-[12.5px] tabular-nums text-ink-soft">{under}</span>}
    </div>
  );
}
