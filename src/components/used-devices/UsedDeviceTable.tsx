"use client";
import { payChoices } from "@/lib/payments/branch-accounts";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { PhoneCard } from "@/components/ui/PhoneCard";
import type { RowAction } from "@/components/ui/RowActions";
import { MoreMenu, type MenuItem } from "@/components/ui/RowMenu";
import { Badge } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { PhoneText } from "@/components/phone/PhoneText";
import { SalePaySheet } from "@/components/sales/SaleActions";
import type { PaymentAccountOption, PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import type { MethodLite } from "@/components/payments/AccountPick";
import type { DeviceListRow, PayState } from "@/lib/services/used-devices";
import { deviceTypeOf, specLine, type DeviceType } from "@/lib/services/used-devices-config";
import { STATUS_PILL } from "./status";
import { PaySellerModal } from "./PaySellerModal";

export type ListCan = { seller: boolean; cost: boolean; paySeller: boolean; collect: boolean; edit: boolean; slip: boolean };
const PAY: Record<PayState, { label: string; tone: "green" | "amber" | "red" }> = { paid: { label: "Paid", tone: "green" }, part: { label: "Part paid", tone: "amber" }, unpaid: { label: "Unpaid", tone: "red" } };
const open = (href: string) => window.open(href, "_blank", "noopener");

/**
 * Used devices list (modules/used-devices.md §2): the device, the seller and how far they are paid, the buyer and what
 * they still owe (sold phones), grade, days, cost, asking price, status, and the row's "···" actions.
 */
export function UsedDeviceTable({ initial, types = [], loadMore, sym, can, showBuyer, sellerMethods, sellerAccounts = [], payment, empty }: {
  initial: Page<DeviceListRow>; types?: DeviceType[]; loadMore: (page: number) => Promise<{ rows: DeviceListRow[]; total: number }>; sym: string; can: ListCan; showBuyer: boolean;
  sellerMethods: MethodLite[]; sellerAccounts?: PaymentAccountOption[]; payment?: { methods: PaymentMethodOption[]; accounts: PaymentAccountOption[] }; empty: ReactNode;
}) {
  const tz = useTimeZone();
  const router = useRouter();
  const [payRow, setPayRow] = useState<DeviceListRow | null>(null);
  const [collectRow, setCollectRow] = useState<DeviceListRow | null>(null);
  const sellerDue = (r: DeviceListRow) => Number(r.sellerDue ?? 0);
  const buyerDue = (r: DeviceListRow) => Number(r.sale?.due ?? 0);
  const menu = (r: DeviceListRow): MenuItem[] => [
    { label: "Open", icon: "eye", href: `/used-devices/${r.serialId}` },
    ...(can.paySeller && !r.buyCancelled && sellerDue(r) > 0.005 ? [{ label: `Pay seller ${fmt(sellerDue(r), sym)}`, icon: "cash", onClick: () => setPayRow(r) }] : []),
    ...(can.collect && payment && r.sale && buyerDue(r) > 0.005 ? [{ label: `Collect ${fmt(buyerDue(r), sym)} from buyer`, icon: "wallet", onClick: () => setCollectRow(r) }] : []),
    { label: "Price tag", icon: "tag", onClick: () => open(`/used-devices/print/tag/${r.serialId}`) },
    ...(can.slip ? [{ label: "Buy slip", icon: "print", onClick: () => open(`/used-devices/print/slip/${r.serialId}`) }] : []),
    ...(can.edit ? [{ label: "Edit details", icon: "pencil", href: `/used-devices/${r.serialId}?do=edit` }] : []),
  ];
  const stop = (e: React.MouseEvent) => e.stopPropagation();
  const cols: Col<DeviceListRow>[] = [
    { key: "phone", label: "Device", mobile: "title", render: (r) => {
      const t = deviceTypeOf({ deviceTypes: types }, r.deviceType);
      const line = types.length ? specLine(t, r, r.specs) : r.colour ?? "";
      return <div className="min-w-0 leading-tight"><span className="font-semibold">{types.length > 1 && <span aria-label={t.label} className="mr-1">{t.icon}</span>}{[r.brand, r.model].filter(Boolean).join(" ") || "—"}</span>
        {line && <div className="text-[12px] text-ink-soft">{line}</div>}</div>;
    } },
    { key: "imei", label: "IMEI / serial", mobile: "sub", render: (r) => <span className="font-mono text-[13px]">{r.imei}</span> },
    { key: "doc", label: "UD no.", mobile: "hide", render: (r) => <span className="whitespace-nowrap text-ink-soft">{r.docNo ?? "—"} · {fmtDate(r.boughtAt, tz)}</span> },
    ...(can.seller ? [{ key: "seller", label: "Seller", mobile: "hide" as const, render: (r: DeviceListRow) => r.seller ? (
      <div className="min-w-0 leading-tight">
        <Link prefetch={false} href={`/contacts/${r.seller.contactId}?as=supplier`} onClick={stop} className="font-medium text-brand hover:underline">{r.seller.name}</Link>
        <div className="flex items-center gap-1 text-[12px] text-ink-soft">{r.seller.mobile ? <PhoneText value={r.seller.mobile} /> : null}
          {r.seller.pay && <Badge tone={PAY[r.seller.pay].tone}>{PAY[r.seller.pay].label}{r.seller.pay !== "paid" && r.sellerDue ? ` · ${fmt(r.sellerDue, sym)} due` : ""}</Badge>}</div>
      </div>) : "—" }] : []),
    ...(showBuyer ? [{ key: "buyer", label: "Buyer", mobile: "hide" as const, render: (r: DeviceListRow) => r.sale ? (
      <div className="min-w-0 leading-tight">
        {r.sale.walkIn || !r.sale.contactId ? <span className="text-ink-soft">Walk-in customer</span> : <Link prefetch={false} href={`/contacts/${r.sale.contactId}?as=customer`} onClick={stop} className="font-medium text-brand hover:underline">{r.sale.name}</Link>}
        <div className="flex items-center gap-1 text-[12px] text-ink-soft">
          <Link prefetch={false} href={`/sales/${r.sale.docId}`} onClick={stop} className="hover:underline">{r.sale.docNo ?? `#${r.sale.docId}`}</Link>
          <Badge tone={PAY[r.sale.pay].tone}>{r.sale.pay === "paid" ? "Paid" : `Owes ${fmt(r.sale.due, sym)}`}</Badge>
        </div>
      </div>) : "—" }] : []),
    { key: "grade", label: "Grade", mobile: "hide", render: (r) => (r.grade ? <Badge tone={r.grade === "D" ? "red" : r.grade === "A" ? "green" : "neutral"}>{r.grade}</Badge> : "—") },
    { key: "days", label: "Days", align: "right", mobile: "hide", render: (r) => <span className={r.days > 60 && r.status === "in_stock" ? "font-semibold text-stop" : ""}>{r.days}</span> },
    ...(can.cost ? [{ key: "cost", label: "Cost", align: "right" as const, mobile: "hide" as const, render: (r: DeviceListRow) => (r.cost != null ? fmt(r.cost, sym) : "—") }] : []),
    { key: "asking", label: "Asking", align: "right", mobile: "value", render: (r) => r.sale ? <span className="leading-tight"><b>{fmt(r.sale.price, sym)}</b><span className="block text-[11.5px] text-ink-soft">sold</span></span> : (r.askingPrice != null ? <b>{fmt(r.askingPrice, sym)}</b> : "—") },
    { key: "status", label: "Status", mobile: "badge", render: (r) => { const p = STATUS_PILL[r.status] ?? { label: r.status, tone: "neutral" as const }; return <span className="flex gap-1"><Badge tone={p.tone}>{p.label}</Badge>{r.status === "in_stock" && !r.listed && <Badge tone="amber">Not listed</Badge>}</span>; } },
    { key: "act", label: "", className: "act w-12 !py-0.5 text-right", mobile: "hide", render: (r) => <MoreMenu items={menu(r)} /> },
  ];
  const card = (r: DeviceListRow) => {
    const t = deviceTypeOf({ deviceTypes: types }, r.deviceType), p = STATUS_PILL[r.status] ?? { label: r.status, tone: "neutral" as const };
    const toSeller = can.paySeller && !r.buyCancelled && sellerDue(r) > 0.005, fromBuyer = can.collect && payment && r.sale && buyerDue(r) > 0.005;
    const acts: RowAction[] = [
      { kind: "link", icon: "eye", title: "View", href: `/used-devices/${r.serialId}` },
      ...(fromBuyer ? [{ kind: "button", icon: "wallet", title: `Collect ${fmt(buyerDue(r), sym)} from buyer`, short: "Collect", tone: "green", onClick: () => setCollectRow(r) } as const] : []),
      ...(toSeller ? [{ kind: "button", icon: "cash", title: `Pay seller ${fmt(sellerDue(r), sym)}`, short: "Pay", tone: "green", onClick: () => setPayRow(r) } as const] : []),
      { kind: "button", icon: "tag", title: "Price tag", short: "Sticker", onClick: () => open(`/used-devices/print/tag/${r.serialId}`) },
      ...(can.edit ? [{ kind: "link", icon: "pencil", title: "Edit details", short: "Edit", href: `/used-devices/${r.serialId}?do=edit` } as const] : []),
      ...(can.slip ? [{ kind: "button", icon: "print", title: "Buy slip", short: "Slip", onClick: () => open(`/used-devices/print/slip/${r.serialId}`) } as const] : []),
    ];
    return <PhoneCard name={[r.brand, r.model].filter(Boolean).join(" ") || "—"} no={<>{r.docNo ?? "—"} · {fmtDate(r.boughtAt, tz)}</>} amount={r.sale ? fmt(r.sale.price, sym) : r.askingPrice != null ? fmt(r.askingPrice, sym) : undefined}
      due={toSeller ? `Owe seller ${fmt(sellerDue(r), sym)}` : fromBuyer ? `Buyer owes ${fmt(buyerDue(r), sym)}` : undefined}
      lines={[types.length ? specLine(t, r, r.specs) : r.colour, <span key="i" className="font-mono text-[13px]">{r.imei}</span>, can.cost && r.cost != null ? `Cost ${fmt(r.cost, sym)}` : null,
        can.seller && r.seller ? `Seller: ${r.seller.name}` : null, r.sale && r.askingPrice != null ? `Asked ${fmt(r.askingPrice, sym)}` : null, r.sale ? `Buyer: ${r.sale.walkIn ? "Walk-in customer" : r.sale.name ?? "—"}` : null]}
      pills={<><Badge tone={p.tone}>{p.label}</Badge>{r.status === "in_stock" && !r.listed && <Badge tone="amber">Not listed</Badge>}{r.grade && <Badge tone={r.grade === "D" ? "red" : "neutral"}>Grade {r.grade}</Badge>}{r.status === "in_stock" && <span className={`text-[13px] ${r.days > 60 ? "font-semibold text-stop" : "text-ink-soft"}`}>{r.days} day{r.days === 1 ? "" : "s"}</span>}</>} acts={acts} />;
  };
  return (
    <>
      <InfiniteTable mobileCard={card} columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.serialId} rowHref={(r) => `/used-devices/${r.serialId}`} empty={empty} />
      {payRow && <PaySellerModal serialId={payRow.serialId} due={sellerDue(payRow)} total={payRow.buy?.total} sym={sym} {...payChoices(sellerMethods, sellerAccounts ?? [], payRow.buyLocationId)} onClose={() => setPayRow(null)} />}
      {collectRow?.sale && payment && (
        <SalePaySheet id={collectRow.sale.docId} docNo={collectRow.sale.docNo} due={buyerDue(collectRow)} {...payChoices(payment.methods, payment.accounts, collectRow.sale.locationId)} sym={sym}
          customer={collectRow.sale.walkIn || !collectRow.sale.contactId ? null : { id: collectRow.sale.contactId, name: collectRow.sale.name ?? "", mobile: collectRow.sale.mobile }}
          onClose={() => setCollectRow(null)} onDone={() => { setCollectRow(null); router.refresh(); }} />
      )}
    </>
  );
}
