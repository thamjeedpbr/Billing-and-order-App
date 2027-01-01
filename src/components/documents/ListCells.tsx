import Link from "next/link";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { fmt } from "@/components/documents/money";
import { fmtDateShort, fmtDateTime } from "@/lib/format";

/**
 * Shared cells for the document lists (sales, purchases, orders, returns): one column per question the user asks —
 * which bill (number + channel, date underneath), who (name, mobile underneath), where, and money (what is paid / due
 * and the status, together). No hooks, so server tables (contact tabs) use them too.
 */

/** Where the bill came from. Icon only — the title says it in words. */
export type Channel = "pos" | "lanes" | "invoice" | "order" | "return" | "purchase";
const CHANNEL: Record<Channel, { icon: string; title: string; tone: string }> = {
  pos: { icon: "pos", title: "Counter sale (POS)", tone: "bg-sky-50 text-sky-700" },
  lanes: { icon: "truck", title: "Van sale (lanes)", tone: "bg-violet-50 text-violet-700" },
  invoice: { icon: "doc", title: "Detailed bill", tone: "bg-[#f1f3f6] text-ink-soft" },
  order: { icon: "orders", title: "Order", tone: "bg-brand-soft text-accent-2" },
  return: { icon: "returns", title: "Return", tone: "bg-red-50 text-red-700" },
  purchase: { icon: "box", title: "Purchase", tone: "bg-[#f1f3f6] text-ink-soft" },
};

/** An order placed on the shop front (docs/27): beside the number in order lists. */
export function OnlineTag({ table }: { /** ordered from this table's code */ table?: string | null }) {
  return <span title={table ? "Ordered from the code on the table" : "Placed on the online store"} className="inline-flex h-5 shrink-0 items-center rounded bg-accent px-1.5 text-[11px] font-bold text-white">{table ?? "Online"}</span>;
}

export function ChannelIcon({ channel }: { channel: Channel }) {
  const c = CHANNEL[channel];
  return <span title={c.title} className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded ${c.tone}`}><Icon name={c.icon} className="h-3.5 w-3.5" /><span className="sr-only">{c.title}</span></span>;
}

/** Number (link) + channel icon on top, date (and time) underneath, anything extra after the date. */
export function DocCell({ no, href, date, withTime = true, channel, extra, tag, inline }: { no: ReactNode; href?: string | null; date: Date | string | null; withTime?: boolean; channel?: Channel; extra?: ReactNode; tag?: ReactNode;
  /** one line: number, icon, date; `extra` goes into the hover title (docs/mockups/ui-polish.html) */ inline?: boolean }) {
  if (inline) return (
    <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap" title={typeof extra === "string" ? extra : undefined}>
      {href ? <Link prefetch={false} href={href} className="font-semibold text-ink hover:text-brand">{no}</Link> : <span className="font-semibold">{no}</span>}
      {channel && <ChannelIcon channel={channel} />}
      {tag}
      <span className="ml-1 text-[12.5px] tabular-nums text-ink-soft">{withTime ? fmtDateTime(date) : fmtDateShort(date)}</span>
    </div>
  );
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5">
        {href ? <Link prefetch={false} href={href} className="font-mono font-semibold text-brand hover:underline">{no}</Link> : <span className="font-mono font-semibold">{no}</span>}
        {channel && <ChannelIcon channel={channel} />}
        {tag}
      </div>
      <div className="whitespace-nowrap text-[11.5px] tabular-nums text-ink-soft">{withTime ? fmtDateTime(date) : fmtDateShort(date)}{extra ? <> · {extra}</> : null}</div>
    </div>
  );
}

/** Customer / supplier: name, and the mobile underneath when there is a real one. */
export function PartyCell({ name, mobile, fallback = "Walk-in", inline }: { name: string | null | undefined; mobile?: string | null; fallback?: string; /** name and mobile on one line */ inline?: boolean }) {
  const phone = mobile && mobile !== "0000000000" ? mobile : null;
  if (inline) return (
    <div className="flex min-w-0 items-center gap-2 whitespace-nowrap">
      <span className={`truncate font-medium ${name ? "" : "text-ink-soft"}`}>{name || fallback}</span>
      {phone && <a href={`tel:${phone}`} className="text-[12.5px] tabular-nums text-ink-soft hover:text-brand">{phone}</a>}
    </div>
  );
  return (
    <div className="min-w-0">
      <div className="truncate font-medium">{name || fallback}</div>
      {phone && <a href={`tel:${phone}`} className="text-[11.5px] tabular-nums text-ink-soft hover:text-brand">{phone}</a>}
    </div>
  );
}

export type MoneyKind = "sale" | "purchase" | "return";
const WORDS: Record<MoneyKind, { paid: string; due: string; partial: string; settled: string }> = {
  sale: { paid: "Paid", due: "Due", partial: "Partial", settled: "Paid" },
  purchase: { paid: "Paid", due: "Due", partial: "Partial", settled: "Paid" },
  // a credit / debit note is settled by a refund or by being set against a bill; what is left is open credit
  return: { paid: "Refunded", due: "Credit open", partial: "Partial", settled: "Settled" },
};

/**
 * Paid / due / status in one cell. Fully paid → the amount + "Paid"; nothing paid → the due + "Due"; part paid → both
 * lines + "Partial". Worked out from the amounts, so it can't disagree with them. Cancelled / draft show only a badge.
 */
export function PaymentCell({ total, paid, sym, kind = "sale", status, cancelledLabel }: { total: string | number; paid: string | number; sym: string; kind?: MoneyKind; status?: string; cancelledLabel?: string }) {
  if (status === "cancelled") return <div className="flex justify-end"><Badge tone="red">{cancelledLabel ?? "Cancelled"}</Badge></div>;
  if (status === "draft") return <div className="flex justify-end"><Badge>Draft</Badge></div>;
  const t = Number(total), p = Number(paid), due = Math.max(t - p, 0), w = WORDS[kind];
  // one line: "₹500.00 paid · ₹200.00 due"
  const line = (label: string, v: number, cls: string) => <span className={`whitespace-nowrap tabular-nums ${cls}`}>{fmt(v, sym)}<span className="ml-1 text-[12px] font-normal text-ink-soft">{label.toLowerCase()}</span></span>;
  let body: ReactNode, badge: ReactNode;
  if (t <= 0.005) { body = <span className="text-ink-soft">—</span>; badge = null; }
  else if (due <= 0.005) { body = <div className="whitespace-nowrap font-semibold tabular-nums text-accent">{fmt(p, sym)}</div>; badge = <Badge tone="green">{w.settled}</Badge>; }
  else if (p <= 0.005) { body = <div className="whitespace-nowrap font-semibold tabular-nums text-accent-2">{fmt(due, sym)}</div>; badge = <Badge tone="red">{w.due}</Badge>; }
  else { body = <span className="flex items-center gap-1.5">{line(w.paid, p, "text-accent")}<span className="text-ink-soft">·</span>{line(kind === "return" ? "Open" : w.due, due, "font-semibold text-accent-2")}</span>; badge = <Badge tone="amber">{w.partial}</Badge>; }
  return (
    <div className="flex items-center justify-end gap-2.5">
      <div className="text-right text-[13px] leading-tight">{body}</div>
      <div className="w-[76px] shrink-0 text-left">{badge}</div>
    </div>
  );
}

/**
 * A contact's running balance, same idea as PaymentCell: owed → amount + Due (Overdue once past their pay term);
 * held for them (advance / credit) → amount + Advance; nothing open → Settled. `limit` shows under the amount.
 */
export function BalanceCell({ balance, overdue, side, sym, limit }: { balance: string | number; overdue?: boolean; side: "customer" | "supplier"; sym: string; limit?: string | number | null }) {
  const b = Number(balance);
  let body: ReactNode, badge: ReactNode;
  if (Math.abs(b) <= 0.005) { body = <span className="text-ink-soft">—</span>; badge = <Badge tone="green">Settled</Badge>; }
  else if (b > 0) { body = <div className={`whitespace-nowrap font-semibold tabular-nums ${overdue ? "text-red-700" : "text-accent-2"}`}>{fmt(b, sym)}</div>; badge = overdue ? <Badge tone="red">Overdue</Badge> : <Badge tone="amber">{side === "customer" ? "Due" : "We owe"}</Badge>; }
  // negative: a customer's advance / credit note, or a supplier who owes us (advance paid, debit note)
  else { body = <div className="whitespace-nowrap font-semibold tabular-nums text-accent">{fmt(-b, sym)}</div>; badge = <Badge tone="blue">{side === "customer" ? "Advance" : "They owe"}</Badge>; }
  return (
    <div className="flex items-center justify-end gap-2.5">
      <div className="text-right text-[12.5px] leading-tight">{body}{limit != null && Number(limit) > 0 && <div className="whitespace-nowrap text-[10.5px] tabular-nums text-ink-soft">limit {fmt(limit, sym)}</div>}</div>
      <div className="w-[76px] shrink-0 text-left">{badge}</div>
    </div>
  );
}

/** Where a document opens, by type. Returns open on their invoice / purchase (they have no page of their own). */
export function docHref(type: string | null | undefined, id: number | null | undefined, parentId?: number | null): string | null {
  if (!type || !id) return null;
  switch (type) {
    case "sale": return `/sales/${id}`;
    case "purchase": return `/purchases/${id}`;
    case "sale_return": return parentId ? `/sales/${parentId}` : null;
    case "purchase_return": return parentId ? `/purchases/${parentId}` : null;
    case "stock_adjustment": case "opening_stock": return `/inventory/adjustments/${id}`;
    case "stock_transfer": return `/inventory/transfers/${id}`;
    case "production": return `/manufacturing/productions/${id}`;
    case "expense": return `/expenses/${id}`;
    default: return null;
  }
}
