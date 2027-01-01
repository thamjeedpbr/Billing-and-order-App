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
import { CATEGORY_LABEL, CORE_SPECS, deviceTypeOf, gradeLabel, questionsFor, usedDeviceSettings, type QuestionCategory } from "@/lib/services/used-devices-config";
import { CONDITION_WORD } from "@/lib/services/used-devices";
import { devicePayments, deviceReturns, type MoneySide } from "@/lib/services/used-devices-money";
import { IdVerifiedToggle, PrintMenu, ReverseReturnButton, SendMenu } from "@/components/used-devices/DeviceExtras";
import { STATUS_PILL } from "@/components/used-devices/status";
import { DeviceActions } from "@/components/used-devices/DeviceActions";
import { Attachments } from "@/components/shared/Attachments";
import { listAttachments } from "@/lib/services/attachments";
import { businessCountry } from "@/lib/countries";
import { FeedbackSlot } from "@/components/feedback/FeedbackSlot";
import { VideoSlot } from "@/components/video/VideoSlot";
import { showPhone } from "@/lib/phone-core";

/**
 * Device page (modules/used-devices.md §3), one page of cards: details and every condition answer, price and profit,
 * payments (to the seller, from the buyer), returns (with Reverse), the seller and their ID, photos, history.
 * Actions in the header, with one Print menu and one Send menu. `?do=edit` / `?do=pay` opens that dialog.
 */
const EVENT: Record<string, string> = { return_reversed: "Return reversed", return_cancelled: "Return cancelled", received: "Bought / received", sold: "Sold", returned: "Returned to seller", restored: "Back in stock", transferred: "Moved between shops", adjusted: "Stock adjustment", void: "Buy cancelled", cost_added: "Cost changed", listed: "Listed for sale", unlisted: "Taken off sale", buyer_returned: "Returned by the buyer", renamed: "Number corrected", status_changed: "Status set by hand", tagged: "Serial added" };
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
  const [history, pay, files, money, returns] = await Promise.all([serialHistory(session, id), paymentOptions(session), listAttachments(db, session.business!.id, "used_device", id),
    devicePayments(db, session, { purchaseId: d.purchaseId, saleDocId: d.sale?.docId ?? null }), deviceReturns(db, session, { serialId: d.serialId, imei: d.imei, status: d.status })]);
  const country = businessCountry(session.business);
  const settings = usedDeviceSettings(session.business!.settings);
  const sym = session.business!.currencySymbol;
  const st = STATUS_PILL[d.status] ?? { label: d.status, tone: "neutral" as const };
  const title = [d.brand, d.model, d.storage].filter(Boolean).join(" ") || d.productName;
  // every answer, grouped: a question is a problem, so "Yes" = found, "No" = checked and fine, no answer = not checked
  const dt = deviceTypeOf(settings, d.deviceType);
  const qs = questionsFor(settings, dt);
  const answered = { yes: qs.filter((q) => d.condition[q.key] === true), no: qs.filter((q) => d.condition[q.key] === false), none: qs.filter((q) => d.condition[q.key] == null) };
  const extraSpecs = dt.specs.filter((f) => !(CORE_SPECS as readonly string[]).includes(f.key));
  const hasSpec = (k: string) => dt.specs.some((f) => f.key === k) || dt.key === "phone";
  const canSlip = can(session, "used_devices.view_seller") || can(session, "used_devices.buy");
  const doOpen = sp.do === "edit" ? ("edit" as const) : sp.do === "pay" ? ("pay" as const) : null;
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
          {d.status === "sold" && d.sale && <FeedbackSlot session={session} source="used_device" sourceId={d.serialId} mobile={d.sale.mobile} customer={d.sale.customer} walkIn={d.sale.walkIn} />}
        </>}
        actions={<DeviceActions
          device={{ serialId: d.serialId, deviceType: d.deviceType, specs: d.specs, status: d.status, listed: d.listed, imei2: d.imei2, model: d.model, storage: d.storage, ram: d.ram, colour: d.colour, batteryHealth: d.batteryHealth, included: d.included, condition: d.condition, grade: d.grade, remarks: d.remarks, askingPrice: d.askingPrice, minPrice: d.minPrice, marginScheme: d.marginScheme, buyPrice: d.money?.buyPrice ?? null, refurbishCost: d.money?.refurbishCost ?? null, paidTotal: d.paidTotal, grandTotal: d.grandTotal,
            purchaseCancelled: d.purchaseStatus === "cancelled", title, imei: d.imei, needsIdProof, sellerId: d.seller ? { type: d.seller.idProofType, number: d.seller.idProofNumber, address: d.seller.address } : null,
            locationId: d.locationId, buyLocationId: d.buyLocationId,
            sale: d.sale ? { docNo: d.sale.docNo, price: d.sale.price, walkIn: d.sale.walkIn, locationId: d.sale.locationId } : null }}
          settings={settings} sym={sym}
          methods={pay.methods.filter((m) => m.kind !== "credit")} accounts={pay.accounts}
          can={{ edit: can(session, "used_devices.edit"), refurbish: can(session, "used_devices.refurbish"), returnToSeller: can(session, "used_devices.return_to_seller"), cancel: can(session, "used_devices.cancel_buy"), editPrice: can(session, "used_devices.edit_buy_price"), repair: !!session.business!.enabledModules?.repair, sell: can(session, "pos.access"), paySeller: can(session, "used_devices.buy"),
            buyerReturn: can(session, "sale.return.create"), refundCash: can(session, "sale.return.refund_cash") }}
          initial={doOpen}
          extra={<>
            <PrintMenu serialId={d.serialId} saleDocId={d.sale?.docId ?? null} canSlip={canSlip} />
            <SendMenu sym={sym} info={{ title, imei: d.imei, grade: d.grade, battery: d.batteryHealth, included: d.included, askingPrice: d.askingPrice, inStock: d.status === "in_stock" && d.listed, shop: session.business!.name,
              seller: canSlip && d.purchaseStatus !== "cancelled" ? { name: d.seller?.name ?? ((d.snapshot.sellerName as string | undefined) ?? null), to: d.seller ? [{ label: "Mobile", value: d.seller.mobile }, { label: "Alternate", value: d.seller.altMobile }] : [], docNo: d.docNo, publicId: d.buyPublicId, total: d.grandTotal, paid: d.paidTotal } : null,
              buyer: d.sale ? { name: d.sale.walkIn ? null : d.sale.customer, to: [{ label: "Mobile", value: d.sale.mobile }, { label: "Alternate", value: d.sale.altMobile }], docNo: d.sale.docNo, publicId: d.sale.publicId, total: d.sale.total, paid: d.sale.paid } : null }} />
          </>}
        />}
      />
      {sp.new === "1" && (
        <Alert tone="success">Bought and saved{d.docNo ? ` as ${d.docNo}` : ""}. <Link href={`/used-devices/print/slip/${d.serialId}`} target="_blank" className="font-semibold underline">Print buy slip</Link> for the seller to sign.</Alert>
      )}
      {needsIdProof && ["in_stock", "in_repair"].includes(d.status) && (
        <Alert tone="info">Save a photo of the seller&apos;s ID proof below (kind “ID proof”) — until then this device can&apos;t be listed or sold.</Alert>
      )}
      <div className="grid gap-3 lg:grid-cols-3">
        <Card className="flex flex-col gap-2 lg:col-span-2">
          <h2 className="font-semibold">Details</h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Fact k="Type" v={`${dt.icon} ${dt.label}`} />
            <Fact k={dt.idLabel} v={d.imei} mono />{(dt.extraIdLabel || d.imei2) && <Fact k={dt.extraIdLabel ?? "Second number"} v={d.imei2 ?? "—"} mono />}
            <Fact k="Product" v={d.productName} /><Fact k="Shop" v={d.location ?? "—"} />
            {hasSpec("ram") && <Fact k="RAM" v={d.ram ?? "—"} />}{hasSpec("colour") && <Fact k="Colour" v={d.colour ?? "—"} />}
            {hasSpec("battery") && <Fact k="Battery health" v={d.batteryHealth != null ? `${d.batteryHealth}%` : "—"} />}
            {extraSpecs.map((f) => <Fact key={f.key} k={f.label} v={d.specs[f.key] != null && d.specs[f.key] !== "" ? `${d.specs[f.key]}${f.unit ? ` ${f.unit}` : ""}` : "—"} />)}
            <Fact k="Days in stock" v={String(d.days)} />
            <Fact k="Came with" v={d.included.length ? d.included.join(", ") : "Nothing"} /><Fact k="Condition score" v={d.conditionScore != null ? String(d.conditionScore) : "—"} />
            <Fact k="Data wiped" v={d.checks.wiped ? `Yes · ${fmtDate(d.checks.wiped.at)}` : "Not ticked"} />
            {(dt.stolenCheck || d.checks.stolenChecked) && <Fact k="Stolen check" v={d.checks.stolenChecked ? `Checked · ${fmtDate(d.checks.stolenChecked.at)}` : "Not ticked"} />}
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="text-[12px] text-ink-soft">Condition check</div>
            <Answers title={`Yes — problem found (${answered.yes.length})`} items={answered.yes} cls="bg-stop-soft text-stop" />
            <Answers title={`No — checked, fine (${answered.no.length})`} items={answered.no} cls="bg-brand-soft text-accent" />
            <Answers title={`Not checked (${answered.none.length})`} items={answered.none} cls="bg-zebra text-ink-soft" collapsed />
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
            {d.purchaseStatus === "cancelled" ? " · cancelled" : !d.money ? null : <> · paid {fmt(d.paidTotal, sym)} of {fmt(d.grandTotal, sym)}</>}
          </div>
          {d.money?.marginSale && <div className="text-[12.5px] text-ink-soft">Margin scheme: margin {fmt(d.money.marginSale.margin, sym)} · taxable {fmt(d.money.marginSale.taxable, sym)} · tax {fmt(d.money.marginSale.tax, sym)}</div>}
          {d.sellerReturn && <div className="text-[13px]">Returned on <Link href={`/purchases/${d.sellerReturn.docId}`} className="font-semibold text-accent hover:underline">{d.sellerReturn.docNo ?? `#${d.sellerReturn.docId}`}</Link>{d.money ? <> · money back {fmt(d.sellerReturn.refunded, sym)}{d.sellerReturn.writtenOff ? ` · written off ${fmt(d.sellerReturn.writtenOff, sym)}` : ""}</> : null}</div>}
          {d.sale && <div className="text-[13px]">Sold on <Link href={`/sales/${d.sale.docId}`} className="font-semibold text-accent hover:underline">{d.sale.docNo ?? `#${d.sale.docId}`}</Link>{d.sale.at ? ` · ${fmtDate(d.sale.at)}` : ""}{d.sale.customer && !d.sale.walkIn && d.sale.contactId ? <> · <Link href={`/contacts/${d.sale.contactId}?as=customer`} className="text-accent hover:underline">{d.sale.customer}</Link></> : " · walk-in customer"} · {fmt(d.sale.price, sym)}</div>}
        </Card>
      </div>
      {d.seller && (
        <Card className="flex flex-col gap-2">
          <h2 className="font-semibold">Seller</h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <div className="min-w-0"><div className="text-[12px] text-ink-soft">Name</div><Link href={`/contacts/${d.seller.contactId}?as=supplier`} className="truncate text-[14.5px] font-semibold text-accent hover:underline">{d.seller.name}</Link></div>
            <Fact k="Mobile" v={showPhone(d.seller.mobile, country)} />
            <div className="min-w-0"><div className="text-[12px] text-ink-soft">ID proof</div>
              <div className="truncate text-[14.5px] font-semibold">{[d.seller.idProofType, d.seller.idProofNumber].filter(Boolean).join(" · ") || "—"}</div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px]">
                {d.seller.idVerifiedAt ? <Badge tone="green">ID verified</Badge> : <Badge tone="amber">Not verified</Badge>}
                {d.seller.idVerifiedAt && <span className="text-ink-soft">{d.seller.idVerifiedBy ? `${d.seller.idVerifiedBy} · ` : ""}{fmtDateTime(d.seller.idVerifiedAt)}</span>}
                <IdVerifiedToggle serialId={d.serialId} verified={!!d.seller.idVerifiedAt} canEdit={can(session, "used_devices.buy") || can(session, "used_devices.edit")} />
              </div>
            </div>
            <Fact k="Address" v={d.seller.address ?? "—"} />
            <Fact k="Declaration" v={d.seller.declarationAccepted ? "Accepted" : "Not accepted"} />
          </div>
        </Card>
      )}
      {(money.seller || money.buyer) && (
        <div className="grid gap-3 lg:grid-cols-2">
          {money.seller && <MoneyCard title="Paid to the seller" side={money.seller} sym={sym} href={`/purchases/${d.purchaseId}`} hrefLabel={d.docNo ?? "the buy"} cancelled={d.purchaseStatus === "cancelled"} dueWord="Still to pay" />}
          {money.buyer && <MoneyCard title="Paid by the buyer" side={money.buyer} sym={sym} href={`/sales/${money.buyer.docId}`} hrefLabel={money.buyer.docNo ?? "the bill"} dueWord="Buyer owes" note="The whole bill — it may hold other items too." />}
        </div>
      )}
      {returns.length > 0 && (
        <Card className="flex flex-col gap-2">
          <h2 className="font-semibold">Returns</h2>
          <div className="overflow-x-auto">
            <table className="dt">
              <thead><tr><th>Return</th><th>Date</th><th>Who</th><th className="text-right">Value</th><th className="text-right">Money back</th><th className="text-right">Fee kept</th><th>Condition</th><th>By</th><th className="w-24" /></tr></thead>
              <tbody>
                {returns.map((r) => (
                  <tr key={r.id} className={r.reversed ? "text-ink-soft" : undefined}>
                    <td>{r.parentId ? <Link href={`${r.kind === "buyer" ? "/sales/" : "/purchases/"}${r.parentId}`} className="font-semibold text-accent hover:underline" title={r.kind === "buyer" ? "Credit note — opens on its bill" : "Debit note — opens on its buy"}>{r.docNo ?? `#${r.id}`}</Link> : r.docNo}
                      {r.reversed && <span className="ml-1"><Badge>Reversed</Badge></span>}
                      {r.note && <div className="line-clamp-1 max-w-72 text-[12px] text-ink-soft" title={r.note}>{r.note}</div>}</td>
                    <td className="whitespace-nowrap">{fmtDate(r.at)}</td>
                    <td>{r.kind === "buyer" ? "Buyer returned it" : "Back to the seller"}</td>
                    <td className="text-right">{r.total != null ? fmt(r.total, sym) : "—"}</td>
                    <td className="text-right">{r.refunded != null ? fmt(r.refunded, sym) : "—"}{r.toWallet ? <div className="text-[12px] text-ink-soft">{fmt(r.toWallet, sym)} to wallet</div> : null}{r.writtenOff ? <div className="text-[12px] text-ink-soft">{fmt(r.writtenOff, sym)} let go</div> : null}</td>
                    <td className="text-right">{r.fee != null ? fmt(r.fee, sym) : "—"}</td>
                    <td>{r.condition ? CONDITION_WORD[r.condition as keyof typeof CONDITION_WORD] ?? r.condition : "—"}</td>
                    <td className="text-ink-soft">{r.by ?? "—"}</td>
                    <td className="text-right">{r.canReverse && <ReverseReturnButton serialId={d.serialId} returnId={r.id} docNo={r.docNo} kind={r.kind} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      <VideoSlot session={session} entity="used_device" entityId={d.serialId} subject={`${title} · ${d.imei}`} defaultStage={d.status === "sold" ? "sell" : "buy"} />
      <Attachments entity="used_device" entityId={d.serialId} initial={shown} kinds={seeId || canUpload ? ["photo", "id_proof", "return_photo"] : ["photo", "return_photo"]} canEdit={canUpload} title="Photos & ID proof" />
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

function Answers({ title, items, cls, collapsed }: { title: string; items: Array<{ key: string; label: string; category: QuestionCategory }>; cls: string; collapsed?: boolean }) {
  if (!items.length) return null;
  const list = <ul className="mt-1 flex flex-wrap gap-1.5">{items.map((q) => <li key={q.key} className={`rounded-md px-2 py-0.5 text-[12.5px] ${cls}`} title={CATEGORY_LABEL[q.category]}>{q.label}</li>)}</ul>;
  return collapsed
    ? <details><summary className="cursor-pointer text-[12.5px] font-medium text-ink-soft">{title}</summary>{list}</details>
    : <div><div className="text-[12.5px] font-medium">{title}</div>{list}</div>;
}

function MoneyCard({ title, side, sym, href, hrefLabel, cancelled, dueWord, note }: { title: string; side: MoneySide; sym: string; href: string; hrefLabel: string; cancelled?: boolean; dueWord: string; note?: string }) {
  const tone = side.state === "paid" ? "green" : side.state === "part" ? "amber" : "red";
  return (
    <Card className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="font-semibold">{title}</h2>
        {cancelled ? <Badge>Cancelled</Badge> : <Badge tone={tone}>{side.state === "paid" ? "Paid" : side.state === "part" ? "Part paid" : "Unpaid"}</Badge>}
        <Link href={href} className="ml-auto text-[13px] font-semibold text-accent hover:underline">{hrefLabel}</Link>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Fact k="Total" v={fmt(side.total, sym)} /><Fact k="Paid" v={fmt(side.paid, sym)} /><Fact k={dueWord} v={fmt(side.due, sym)} />
      </div>
      {side.rows.length ? (
        <table className="dt">
          <thead><tr><th>Date</th><th className="text-right">Amount</th><th>How</th><th>By</th><th>Reference</th></tr></thead>
          <tbody>
            {side.rows.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap">{fmtDate(r.at)}</td>
                <td className="text-right font-semibold tabular-nums">{fmt(r.amount, sym)}</td>
                <td>{r.method ?? "—"}</td><td className="text-ink-soft">{r.by ?? "—"}</td>
                <td className="text-ink-soft">{r.referenceNo ?? "—"}{r.note ? <div className="line-clamp-1 max-w-48 text-[11.5px]" title={r.note}>{r.note}</div> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="text-[13px] text-ink-soft">No payments yet.</p>}
      {Number(side.credit) > 0.005 && <p className="text-[12px] text-ink-soft">{fmt(side.credit, sym)} of “paid” is a return set against it, not money.</p>}
      {note && <p className="text-[12px] text-ink-soft">{note}</p>}
    </Card>
  );
}

function Fact({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return <div className="min-w-0"><div className="text-[12px] text-ink-soft">{k}</div><div className={`truncate text-[14.5px] font-semibold ${mono ? "font-mono" : ""}`}>{v}</div></div>;
}
