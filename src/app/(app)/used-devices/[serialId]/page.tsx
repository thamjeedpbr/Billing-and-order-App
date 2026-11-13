import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { Alert, Badge, Card, RecordHeader } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { getDevice } from "@/lib/services/used-devices";
import { serialHistory } from "@/lib/services/serials";
import { paymentOptions } from "@/lib/services/purchase-options";
import { gradeLabel, usedDeviceSettings } from "@/lib/services/used-devices-config";
import { STATUS_PILL } from "@/components/used-devices/status";
import { DeviceActions } from "@/components/used-devices/DeviceActions";
import { Attachments } from "@/components/shared/Attachments";
import { listAttachments } from "@/lib/services/attachments";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";

/** Device page (modules/used-devices.md §3): specs and condition, price and profit, the buy, the seller, history, actions. */
const EVENT: Record<string, string> = { received: "Bought / received", sold: "Sold", returned: "Returned to seller", restored: "Back in stock", transferred: "Moved between shops", adjusted: "Stock adjustment", void: "Buy cancelled", cost_added: "Cost changed", listed: "Listed for sale", unlisted: "Taken off sale" };
const HREF: Record<string, string> = { sale: "/sales/", sale_return: "/sales/", purchase: "/purchases/", purchase_return: "/purchases/" };

export default async function DevicePage({ params, searchParams }: { params: Promise<{ serialId: string }>; searchParams: SP }) {
  const session = await requirePermission("used_devices.view");
  const { serialId } = await params;
  const sp = await searchParams;
  const id = Number(serialId);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const d = await getDevice(await getDb(), session, id);
  if (!d) notFound();
  const db = await getDb();
  const [history, pay, files] = await Promise.all([serialHistory(session, id), paymentOptions(session), listAttachments(db, session.business!.id, "used_device", id)]);
  const settings = usedDeviceSettings(session.business!.settings);
  const sym = session.business!.currencySymbol;
  const st = STATUS_PILL[d.status] ?? { label: d.status, tone: "neutral" as const };
  const title = [d.brand, d.model, d.storage].filter(Boolean).join(" ") || d.productName;
  const problems = settings.questions.filter((q) => d.condition[q.key] === true);
  // the seller's ID image is seller data: shown with used_devices.view_seller (or to whoever is buying, on the buy's own page)
  const seeId = can(session, "used_devices.view_seller");
  const hasIdProof = files.some((f) => f.kind === "id_proof");
  const shown = seeId ? files : files.filter((f) => f.kind !== "id_proof");
  const canUpload = can(session, "used_devices.buy") || can(session, "used_devices.edit");
  const needsIdProof = settings.idRequired && !hasIdProof;
  return (
    <div className="flex flex-col gap-3">
      <RecordHeader
        backHref="/used-devices" title={title} code={d.imei} meta={d.docNo ? `${d.docNo} · ${fmtDate(d.boughtAt)}` : undefined}
        pills={<>
          {d.grade && <Badge tone={d.grade === "D" ? "red" : "blue"}>Grade {d.grade} · {gradeLabel(settings.grades, d.grade)}</Badge>}
          <Badge tone={st.tone}>{st.label}</Badge>
          {d.status === "in_stock" && !d.listed && <Badge tone="amber">Not listed</Badge>}
          {d.marginScheme && <Badge>Margin scheme</Badge>}
        </>}
        actions={<DeviceActions
          device={{ serialId: d.serialId, status: d.status, listed: d.listed, imei2: d.imei2, model: d.model, storage: d.storage, ram: d.ram, colour: d.colour, batteryHealth: d.batteryHealth, included: d.included, condition: d.condition, grade: d.grade, remarks: d.remarks, askingPrice: d.askingPrice, minPrice: d.minPrice, marginScheme: d.marginScheme, buyPrice: d.money?.buyPrice ?? null, refurbishCost: d.money?.refurbishCost ?? null, paidTotal: d.paidTotal, grandTotal: d.grandTotal,
            purchaseCancelled: d.purchaseStatus === "cancelled", title, imei: d.imei, needsIdProof }}
          settings={settings} sym={sym}
          methods={pay.methods.filter((m) => m.kind !== "credit").map((m) => ({ id: m.id, name: m.name }))}
          can={{ edit: can(session, "used_devices.edit"), refurbish: can(session, "used_devices.refurbish"), returnToSeller: can(session, "used_devices.return_to_seller"), cancel: can(session, "used_devices.cancel_buy"), editPrice: can(session, "used_devices.edit_buy_price"), repair: !!session.business!.enabledModules?.repair, sell: can(session, "pos.access"), paySeller: can(session, "used_devices.buy") }}
        />}
      />
      {sp.new === "1" && (
        <Alert tone="success">Bought and saved{d.docNo ? ` as ${d.docNo}` : ""}. <Link href={`/used-devices/print/slip/${d.serialId}`} target="_blank" className="font-semibold underline">Print buy slip</Link> for the seller to sign.</Alert>
      )}
      {needsIdProof && ["in_stock", "in_repair"].includes(d.status) && (
        <Alert tone="info">Save a photo of the seller&apos;s ID proof below (kind “ID proof”) — until then this phone can&apos;t be listed or sold.</Alert>
      )}
      <div className="grid gap-3 lg:grid-cols-3">
        <Card className="flex flex-col gap-2 lg:col-span-2">
          <h2 className="font-semibold">Details</h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Fact k="IMEI 1" v={d.imei} mono /><Fact k="IMEI 2" v={d.imei2 ?? "—"} mono />
            <Fact k="Product" v={d.productName} /><Fact k="Shop" v={d.location ?? "—"} />
            <Fact k="RAM" v={d.ram ?? "—"} /><Fact k="Colour" v={d.colour ?? "—"} />
            <Fact k="Battery health" v={d.batteryHealth != null ? `${d.batteryHealth}%` : "—"} /><Fact k="Days in stock" v={String(d.days)} />
            <Fact k="Came with" v={d.included.length ? d.included.join(", ") : "Nothing"} /><Fact k="Condition score" v={d.conditionScore != null ? String(d.conditionScore) : "—"} />
          </div>
          <div>
            <div className="text-[12px] text-ink-soft">Problems found</div>
            {problems.length ? <ul className="mt-1 flex flex-wrap gap-1.5">{problems.map((q) => <li key={q.key} className="rounded-md bg-stop-soft px-2 py-0.5 text-[13px] text-stop">{q.label}</li>)}</ul> : <p className="text-[13.5px]">None ticked</p>}
          </div>
          {d.remarks && <div><div className="text-[12px] text-ink-soft">Remarks</div><p className="whitespace-pre-line text-[13.5px]">{d.remarks}</p></div>}
        </Card>
        <Card className="flex flex-col gap-2">
          <h2 className="font-semibold">Price</h2>
          <div className="grid grid-cols-2 gap-3">
            <Fact k="Asking price" v={d.askingPrice != null ? fmt(d.askingPrice, sym) : "—"} />
            <Fact k="Minimum price" v={d.minPrice != null ? fmt(d.minPrice, sym) : "—"} />
            {d.money && <>
              <Fact k="Price paid" v={fmt(d.money.buyPrice, sym)} />
              <Fact k="Refurbish" v={fmt(d.money.refurbishCost, sym)} />
              <Fact k="Cost now" v={d.money.cost != null ? fmt(d.money.cost, sym) : "—"} />
              {d.sale ? <Fact k="Profit" v={d.money.profit != null ? fmt(d.money.profit, sym) : "—"} /> : <Fact k="Expected profit" v={d.money.expectedProfit != null ? fmt(d.money.expectedProfit, sym) : "—"} />}
            </>}
          </div>
          <div className="mt-1 border-t border-line-soft pt-2 text-[13px]">
            Buy <Link href={`/purchases/${d.purchaseId}`} className="font-semibold text-accent hover:underline">{d.docNo ?? `#${d.purchaseId}`}</Link>
            {d.purchaseStatus === "cancelled" ? " · cancelled" : <> · paid {fmt(d.paidTotal, sym)} of {fmt(d.grandTotal, sym)}</>}
          </div>
          {d.money?.marginSale && <div className="text-[12.5px] text-ink-soft">Margin scheme: margin {fmt(d.money.marginSale.margin, sym)} · taxable {fmt(d.money.marginSale.taxable, sym)} · tax {fmt(d.money.marginSale.tax, sym)}</div>}
          {d.sellerReturn && <div className="text-[13px]">Returned on <Link href={`/purchases/${d.sellerReturn.docId}`} className="font-semibold text-accent hover:underline">{d.sellerReturn.docNo ?? `#${d.sellerReturn.docId}`}</Link>{d.money ? <> · money back {fmt(d.sellerReturn.refunded, sym)}{d.sellerReturn.writtenOff ? ` · written off ${fmt(d.sellerReturn.writtenOff, sym)}` : ""}</> : null}</div>}
          {d.sale && <div className="text-[13px]">Sold on <Link href={`/sales/${d.sale.docId}`} className="font-semibold text-accent hover:underline">{d.sale.docNo ?? `#${d.sale.docId}`}</Link>{d.sale.at ? ` · ${fmtDate(d.sale.at)}` : ""}{d.sale.customer ? ` · ${d.sale.customer}` : ""} · {fmt(d.sale.price, sym)}</div>}
        </Card>
      </div>
      {d.seller && (
        <Card className="flex flex-col gap-2">
          <h2 className="font-semibold">Seller</h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Fact k="Name" v={d.seller.name} /><Fact k="Mobile" v={showPhone(d.seller.mobile, businessCountry(session.business))} />
            <Fact k="ID proof" v={[d.seller.idProofType, d.seller.idProofNumber].filter(Boolean).join(" · ") || "—"} />
            <Fact k="Address" v={d.seller.address ?? "—"} />
            <Fact k="Declaration" v={d.seller.declarationAccepted ? "Accepted" : "Not accepted"} />
          </div>
        </Card>
      )}
      <Attachments entity="used_device" entityId={d.serialId} initial={shown} kinds={seeId || canUpload ? ["photo", "id_proof"] : ["photo"]} canEdit={canUpload} title="Photos & ID proof" />
      <div className="overflow-hidden rounded-[10px] border border-line bg-white">
        <table className="dt">
          <thead><tr><th className="w-44">When</th><th>What happened</th><th className="w-40">Shop</th><th className="w-36">Status</th></tr></thead>
          <tbody>
            {history.map((e) => (
              <tr key={e.id}>
                <td className="text-ink-soft">{fmtDateTime(e.at)}</td>
                <td>
                  {EVENT[e.event] ?? e.event}
                  {e.documentId && <> · {HREF[e.docType ?? ""] ? <Link href={`${HREF[e.docType!]}${e.documentId}`} className="font-semibold text-accent hover:underline">{e.docNo ?? `#${e.documentId}`}</Link> : <span>{e.docNo ?? `#${e.documentId}`}</span>}</>}
                  {e.userName ? <span className="text-ink-soft"> · {e.userName}</span> : null}
                  {e.note && (d.money || !/^(Refurbish|Price paid|Cost)/.test(e.note)) ? <div className="text-[12px] text-ink-soft">{e.note}</div> : null}
                </td>
                <td>{e.locationName ?? "—"}</td>
                <td>{e.toStatus ? <Badge tone={STATUS_PILL[e.toStatus]?.tone ?? "neutral"}>{STATUS_PILL[e.toStatus]?.label ?? e.toStatus}</Badge> : null}</td>
              </tr>
            ))}
            {!history.length && <tr><td colSpan={4} className="text-ink-soft">No history yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Fact({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return <div className="min-w-0"><div className="text-[12px] text-ink-soft">{k}</div><div className={`truncate text-[14.5px] font-semibold ${mono ? "font-mono" : ""}`}>{v}</div></div>;
}
