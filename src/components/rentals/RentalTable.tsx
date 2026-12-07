"use client";
import { useState, type ReactNode } from "react";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { RowActions, type RowAction } from "@/components/ui/RowActions";
import { Badge } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone, usePublicOrigin } from "@/components/phone/CountryContext";
import type { RentalRow } from "@/lib/services/rental-queries";
import { STATUS_LABEL, STATUS_TONE } from "./util";
import { PhoneText } from "@/components/phone/PhoneText";
import { WhatsAppSendModal } from "@/components/phone/WhatsAppSend";
import { MSG_LABEL, rentalMessage, type RentalMsgKind } from "./messages";

/** What the row buttons may do (each gated by its permission on the server page). */
export type RentalRowPerms = { update: boolean; money: boolean; cancel: boolean; print: boolean };

const msgKind = (r: RentalRow): RentalMsgKind => r.status === "draft" ? "quote" : r.status === "confirmed" ? "pickup" : r.status === "out" ? (r.overdue ? "overdue" : "due_tomorrow") : "closed";

export function RentalTable({ initial, loadMore, sym, empty, perms, shop }: { initial: Page<RentalRow>; loadMore: (page: number) => Promise<{ rows: RentalRow[]; total: number }>; sym: string; empty: ReactNode; perms?: RentalRowPerms; shop?: string }) {
  const tz = useTimeZone(); const origin = usePublicOrigin();
  const [wa, setWa] = useState<RentalRow | null>(null);
  const actions = (r: RentalRow): RowAction[] => {
    const a: RowAction[] = [{ kind: "link", icon: "eye", title: "Open", href: `/rentals/${r.id}` }];
    if (perms?.update && r.status === "draft") a.push({ kind: "link", icon: "pencil", title: "Edit", href: `/rentals/${r.id}/edit` });
    if (perms?.money && ["confirmed", "out", "returned"].includes(r.status)) a.push({ kind: "link", icon: "cash", title: "Take money", href: `/rentals/${r.id}?do=money`, tone: "green" });
    if (perms?.print) a.push({ kind: "link", icon: "print", title: r.status === "draft" ? "Print quote" : "Print agreement", href: `/rentals/${r.id}/agreement` });
    if (r.mobile && r.status !== "cancelled") a.push({ kind: "button", icon: "whatsapp", title: "WhatsApp", onClick: () => setWa(r), tone: "green" });
    if (perms?.cancel && ["draft", "confirmed", "out"].includes(r.status)) a.push({ kind: "link", icon: "ban", title: "Cancel", href: `/rentals/${r.id}?do=cancel`, tone: "red" });
    return a;
  };
  const cols: Col<RentalRow>[] = [
    { key: "no", label: "Rent no", render: (r) => <span className="font-mono font-semibold">{r.rentNo}</span> },
    { key: "customer", label: "Customer", render: (r) => <><div className="font-medium">{r.customer}</div><div className="text-[11.5px] text-ink-soft"><PhoneText value={r.mobile} /></div></> },
    { key: "dates", label: "Start → end", render: (r) => <span className={`tabular-nums text-[12.5px] ${r.overdue ? "font-semibold text-red-700" : ""}`}>{fmtDateTime(r.startAt, tz)} → {fmtDateTime(r.endAt, tz)}</span> },
    { key: "items", label: "Items", render: (r) => <span className="text-[12.5px]">{r.items}{r.status === "out" && r.back > 0 ? ` · ${r.back} of ${r.out + r.back} back` : ""}{r.delivery ? " · delivery" : ""}</span> },
    { key: "status", label: "Status", render: (r) => <span className="flex gap-1"><Badge tone={STATUS_TONE[r.status] ?? "neutral"}>{STATUS_LABEL[r.status] ?? r.status}</Badge>{r.overdue && <Badge tone="red">overdue</Badge>}</span> },
    { key: "total", label: "Total", align: "right", render: (r) => <span className="font-semibold tabular-nums">{fmt(r.total, sym)}{r.due && Number(r.due) > 0 && <div className="text-[11px] font-normal text-accent-2">due {fmt(r.due, sym)}</div>}</span> },
    ...(perms ? [{ key: "act", label: "Actions", className: "act w-48 !py-0.5 text-right", render: (r: RentalRow) => <RowActions items={actions(r)} /> }] : []),
  ];
  return <>
    <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/rentals/${r.id}`} empty={empty} rowClassName={(r) => (r.overdue ? "bg-red-50/40" : undefined)} />
    {wa && <WhatsAppSendModal title={`${MSG_LABEL[msgKind(wa)]} — ${wa.customer}`} to={[{ label: "Mobile", value: wa.mobile }, { label: "Alternate", value: wa.altMobile }]}
      message={rentalMessage(msgKind(wa), { rentNo: wa.rentNo, customer: wa.customer, shop: shop ?? "", startAt: wa.startAt, endAt: wa.endAt, total: fmt(wa.total, sym), link: `${origin}/r/${wa.token}`, timeZone: tz })}
      onClose={() => setWa(null)} />}
  </>;
}
