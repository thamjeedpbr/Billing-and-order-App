"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { RowActions } from "@/components/ui/RowActions";
import { DocCell, PartyCell, PaymentCell } from "@/components/documents/ListCells";
import { PhoneCard } from "@/components/ui/PhoneCard";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fmt } from "@/components/documents/money";
import type { ReturnRow as Row } from "@/lib/services/returns";

/**
 * Sales returns (credit notes) / purchase returns (debit notes), same shape as the invoice lists. A return has no page
 * of its own: it opens on its invoice / purchase (the Returns card there), a money-only note on the contact.
 */
export function ReturnTable({ initial, loadMore, sym, kind, canPrint = false, empty }: { canPrint?: boolean; initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; kind: "sale_return" | "purchase_return"; empty: React.ReactNode }) {
  const sale = kind === "sale_return";
  const tz = useTimeZone();
  const base = sale ? "/sales/" : "/purchases/";
  const print = (r: Row) => (canPrint && r.status !== "cancelled" && r.parentId ? [{ kind: "button", icon: "print", title: sale ? "Print credit note" : "Print debit note", short: "Print", onClick: () => window.open(`/print/doc/${kind}/${r.id}`, "_blank", "noopener") } as const] : []);
  const hrefOf = (r: Row) => r.parentId ? `${base}${r.parentId}` : r.contactId ? `/contacts/${r.contactId}?as=${sale ? "customer" : "supplier"}&tab=returns` : null;
  const cols: Col<Row>[] = [
    { key: "no", label: sale ? "Credit note" : "Debit note", render: (r) => <DocCell inline no={r.docNo ?? `#${r.id}`} href={hrefOf(r)} date={r.docDate} withTime={sale} channel="return" extra={r.by ? `by ${r.by}` : null} /> },
    { key: "against", label: sale ? "Against invoice" : "Against purchase", render: (r) => r.parentId
      ? <Link prefetch={false} href={`${base}${r.parentId}`} className="font-mono text-[12.5px] text-brand hover:underline">{r.parentNo ?? `#${r.parentId}`}</Link>
      : <Badge>money only</Badge> },
    { key: "party", label: sale ? "Customer" : "Supplier", render: (r) => <PartyCell inline name={r.contact} mobile={r.mobile} fallback="—" /> },
    { key: "items", label: "Items", render: (r) => <div className="max-w-64 truncate text-[13px] text-ink-soft" title={r.items ?? r.notes ?? ""}>{r.items ?? r.notes ?? "—"}</div> },
    { key: "loc", label: "Location", render: (r) => <span className="text-ink-soft">{r.location}</span> },
    { key: "total", label: "Value", align: "right", render: (r) => <span className={r.status === "cancelled" ? "tabular-nums text-ink-soft line-through" : "font-semibold tabular-nums"}>{fmt(r.grandTotal, sym)}</span> },
    { key: "pay", label: "Refund / credit", align: "right", render: (r) => <PaymentCell total={r.grandTotal} paid={r.paidTotal} sym={sym} kind="return" status={r.status === "cancelled" ? "cancelled" : undefined} /> },
    { key: "act", label: "Actions", className: "act w-24 !py-0.5 text-right", render: (r) => <RowActions items={[
      ...(r.parentId ? [{ kind: "link", icon: "eye", title: sale ? "Open invoice" : "Open purchase", href: `${base}${r.parentId}`, rowKey: "o" } as const] : []),
      ...(r.contactId ? [{ kind: "link", icon: "users", title: sale ? "Open customer" : "Open supplier", href: `/contacts/${r.contactId}?as=${sale ? "customer" : "supplier"}&tab=returns`, rowKey: "c" } as const] : []),
      ...print(r),
    ]} /> },
  ];
  const card = (r: Row) => (
    <PhoneCard name={r.contact ?? "Walk-in customer"} no={<>{r.docNo ?? `#${r.id}`} · {fmtDate(r.docDate, tz)}</>} amount={fmt(r.grandTotal, sym)} struck={r.status === "cancelled"}
      lines={[r.parentId ? `${sale ? "Bill" : "Purchase"} ${r.parentNo ?? `#${r.parentId}`}` : "Money only", r.items ?? r.notes]}
      pills={<PaymentCell total={r.grandTotal} paid={r.paidTotal} sym={sym} kind="return" status={r.status === "cancelled" ? "cancelled" : undefined} />}
      acts={[
        ...(r.parentId ? [{ kind: "link", icon: "eye", title: sale ? "Open invoice" : "Open purchase", short: sale ? "View bill" : "View purchase", href: `${base}${r.parentId}` } as const] : []),
        ...(r.contactId ? [{ kind: "link", icon: "users", title: sale ? "Open customer" : "Open supplier", href: `/contacts/${r.contactId}?as=${sale ? "customer" : "supplier"}&tab=returns` } as const] : []),
        ...print(r),
      ]} />
  );
  return <InfiniteTable mobileCard={card} columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => hrefOf(r) ?? ""} empty={empty}
    keys={{ hints: [["O", sale ? "open the invoice" : "open the purchase"], ["C", sale ? "open the customer" : "open the supplier"]] }} />;
}
