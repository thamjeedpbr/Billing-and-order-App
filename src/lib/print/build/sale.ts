import "server-only";
import Decimal from "decimal.js";
import QRCode from "qrcode";
import { and, desc, eq } from "drizzle-orm";
import type { Session } from "@/lib/auth/session";
import { getDb, schema as s } from "@/lib/db/client";
import { getSale } from "@/lib/services/sales";
import { publicShop } from "@/lib/services/public-docs";
import { repairBillNote } from "@/lib/services/repair";
import { MARGIN_SCHEME_NOTE, usedInvoiceInfo } from "@/lib/services/used-devices";
import { lineDiscountInc, storedPriceMode } from "@/lib/services/documents";
import { sellerAddressFor, zatcaPrintable, zatcaSettings } from "@/lib/services/zatca";
import { xmlTotals } from "@/lib/zatca/sign";
import { einvoiceMetaOf } from "@/lib/services/einvoice";
import { businessCountry } from "@/lib/countries";
import { printPhone } from "@/lib/phone";
import { serialNote } from "@/lib/serials";
import { ARABIC_COUNTRIES, taxWords } from "@/lib/tax-system";
import { displayTimeZone } from "@/lib/format";
import { billLoyalty } from "@/lib/services/loyalty";
import { loyaltySettings, loyaltyWords, type PrintLoyalty } from "@/lib/loyalty-config";
import { can } from "@/lib/auth/session";
import { zatcaTlv } from "@/lib/zatca";
import { validSaudiVat } from "@/lib/zatca/qr";
import { stateCode, stateLabel } from "@/lib/gst/states";
import { amountInWords, amountInWordsAr } from "@/lib/words";
import { ARABIC_WORDS_COUNTRIES, type GstSplit, type PrintDoc, type DocKind, type PrintLine, type PrintLocale } from "../doc";

const D = (v: string | number | null | undefined) => new Decimal(v || 0);
const s2 = (v: Decimal) => v.toFixed(2);

/**
 * A final sale as a PrintDoc. POS bills (and kitchen / token orders billed at the counter) are
 * `pos_bill`; invoices made in the table view are `sale_invoice`. Null when the sale doesn't exist, isn't the
 * user's to see, or is neither final nor cancelled (an open sales order prints its token slip instead). The maths is the A4 invoice's (docs/33 P0: same print as before): rates shown
 * before tax and before discount, so Rate × Qty − Disc = Taxable value, + Tax = Amount.
 */
export async function buildSalePrintDoc(session: Session, id: number): Promise<PrintDoc | null> {
  const sale = await getSale(session, id);
  // a cancelled bill prints too, stamped CANCELLED (a draft does not)
  if (!sale || (sale.status !== "final" && sale.status !== "cancelled")) return null;
  const isPos = sale.subType === "pos" || !!sale.tokenNo || !!sale.orderType;
  // docs/36 Phase B: a debit note against a bill prints as a debit note (its own layout, "Debit Note / إشعار مدين"),
  // naming the bill it charges more on and why — as a credit note does (build/document.ts)
  if (sale.subType === "debit") {
    const db = await getDb();
    const [bill] = sale.parentId ? await db.select({ docNo: s.documents.docNo }).from(s.documents).where(and(eq(s.documents.id, sale.parentId), eq(s.documents.businessId, session.business!.id))) : [];
    const refs = [...(bill?.docNo ? [{ label: "Original invoice", labelAr: "الفاتورة الأصلية", value: bill.docNo }] : []), ...(sale.notes ? [{ label: "Reason", labelAr: "السبب", value: sale.notes }] : [])];
    return toPrintDoc(session, sale, { kind: "debit_note", refs });
  }
  return toPrintDoc(session, sale, { kind: isPos ? "pos_bill" : "sale_invoice" });
}

/** A loaded document (getSale's shape; build/document.ts loads the other types the same way). */
export type Printable = NonNullable<Awaited<ReturnType<typeof getSale>>>;
export type PrintAs = {
  kind: DocKind;
  /** "Bill to" (default), "Supplier", "Deliver to" */
  partyRole?: string;
  refs?: PrintDoc["refs"];
  /** delivery note: quantities only */
  noPrices?: boolean;
  /** quotations, orders, purchases: no paid / due status */
  noPayments?: boolean;
  status?: PrintDoc["status"];
};
/** ZATCA: a bill that used an advance names the advance invoice and what it deducted (services/zatca.ts zatcaSignTx). */
/** Only a bill that got price-group prices says "You saved"; its bill discount counts too. */
function youSaved(meta: unknown, discount: string) {
  const group = D((meta as { groupSaving?: string } | null)?.groupSaving);
  return group.gt(0) ? group.plus(D(discount)) : group;
}

function lessAdvance(meta: unknown): NonNullable<PrintAs["refs"]> {
  const kept = ((meta as Record<string, unknown> | null)?.zatcaPrepaid ?? []) as Array<{ id: string; taxable: string; tax: string }>;
  return kept.map((p) => ({ label: "Less advance", labelAr: "يخصم دفعة مقدمة", value: `${p.id} · ${D(p.taxable).plus(D(p.tax)).toFixed(2)}` }));
}

/** Sales tax documents carry the country's QR (ZATCA / IRN) and the ZATCA kind; the rest don't. */
const TAX_KINDS: DocKind[] = ["sale_invoice", "pos_bill", "credit_note", "debit_note", "advance_invoice"];

/** Any document as a PrintDoc: the maths and the country rules of the sales invoice, the kind and party as asked. */
export async function toPrintDoc(session: Session, sale: Printable, as: PrintAs): Promise<PrintDoc> {
  const b = session.business!;
  const taxDoc = TAX_KINDS.includes(as.kind);
  const db = await getDb();
  const tw = taxWords(b);
  const country = businessCountry(b);
  const locale: PrintLocale = {
    currency: (b.currencyCode || country.currencyCode || "INR").toUpperCase(),
    symbol: b.currencySymbol || country.currencySymbol,
    placement: b.currencyPlacement === "after" ? "after" : "before",
    timeZone: b.timeZone || displayTimeZone(),
  };
  const phone = (v: string | null | undefined) => (v ? printPhone(v, country) : null);

  const [used, repairNote, shop, addr, own, signed] = await Promise.all([
    usedInvoiceInfo(db, b.id, sale.id),
    sale.subType === "repair" ? repairBillNote(db, b.id, sale.id) : Promise.resolve(null),
    publicShop(b.id, { locationId: sale.locationId }),
    sale.contactId ? db.select().from(s.contactAddresses).where(eq(s.contactAddresses.contactId, sale.contactId)).orderBy(desc(s.contactAddresses.isDefaultBilling), s.contactAddresses.id).limit(1) : Promise.resolve([]),
    tw.zatca && sale.locationId ? db.select({ zatcaAddress: s.locations.zatcaAddress }).from(s.locations).where(eq(s.locations.id, sale.locationId)) : Promise.resolve([]),
    // Saudi Arabia: Phase 2 QR (hash, signature, key) once the bill is signed (services/zatca.ts), else Phase 1 (lib/zatca/qr.ts)
    tw.zatca ? db.select({ kind: s.zatcaDocuments.kind, uuid: s.zatcaDocuments.uuid, qr: s.zatcaDocuments.qr, xml: s.zatcaDocuments.xml, clearedXml: s.zatcaDocuments.clearedXml, status: s.zatcaDocuments.status }).from(s.zatcaDocuments).where(eq(s.zatcaDocuments.documentId, sale.id)) : Promise.resolve([]),
  ]);

  // ---- QR: ZATCA (Saudi Arabia) or the IRP's signed QR (India e-invoice; a cancelled IRN no longer prints)
  // a signed bill prints what ZATCA has (services/zatca.ts zatcaPrintable): a B2B invoice only once cleared
  const z2 = taxDoc ? zatcaPrintable(signed[0]) : null;
  // Phase 1 QR: no Phase 2, a bill not signed yet, or a B2B bill still waiting for clearance
  const phase1 = () => (tw.zatca && b.taxNumber1 ? zatcaTlv({ seller: b.name, vatNumber: b.taxNumber1, time: new Date(sale.docDate), total: sale.grandTotal, vat: sale.taxAmount }) : null);
  const zatcaText = !taxDoc ? null : z2 ? (z2.qr ?? (z2.phase1 ? phase1() : null)) : phase1();
  const einv = tw.india && taxDoc ? einvoiceMetaOf(sale.meta) : null;
  const irn = einv?.status === "generated" && einv.irn ? { irn: einv.irn, ackNo: einv.ackNo ?? null, ackDate: einv.ackDate ?? null, ewbNo: einv.ewbNo ?? null, ewbValidTill: einv.ewbValidTill ?? null } : null;
  const qrText = zatcaText ?? (irn ? einv!.signedQr ?? null : null);
  const qrSvg = qrText ? await QRCode.toString(qrText, { type: "svg", margin: 1, errorCorrectionLevel: qrText.length > 600 ? "L" : "M" }) : null;

  // ---- seller: Saudi Arabia prints the national address the signed invoice carries (services/zatca.ts sellerAddressFor)
  const na = tw.zatca ? sellerAddressFor(zatcaSettings(b.settings), own[0]?.zatcaAddress) : null;
  const national = na ? nationalLine(na) : "";

  // ---- lines
  const lines: Array<PrintLine & Partial<GstSplit>> = sale.lines.map((r) => {
    const l = r.l;
    const qty = D(l.quantity);
    // a used phone under the GST margin scheme: shown at its price, its tax (on the margin) is not shown to the buyer
    const u = used?.lines[l.id] ?? null;
    const margin = !!u?.margin;
    const fct = !margin && storedPriceMode(l) === "inclusive" ? D(l.taxRate).div(100).plus(1) : new Decimal(1);
    const before = D(l.unitPriceBeforeDiscount);
    const discUnit = l.lineDiscountType === "percentage" ? before.mul(D(l.lineDiscountValue)).div(100) : l.lineDiscountType ? D(l.lineDiscountValue) : new Decimal(0);
    return {
      id: l.id,
      // a stray "|" or space typed before the name does not print
      name: `${r.productName.replace(/^[\s|]+/, "")}${r.variationName !== "DEFAULT" ? ` - ${r.variationName}` : ""}`,
      nameAr: ARABIC_COUNTRIES.has(tw.country) ? r.productNameAr ?? null : null,
      // purchases: the batch, and what has arrived of what was ordered
      note: [l.note, l.lotNumber && `Batch ${l.lotNumber}`, as.kind === "goods_received" && l.quantityReceived != null && !D(l.quantityReceived).eq(qty) && `Received ${D(l.quantityReceived).toString()} of ${qty.toString()}`].filter(Boolean).join("\n") || null,
      category: r.category, sku: r.sku, hsn: r.hsn,
      usedNote: u ? `Used device${u.imei ? ` · IMEI ${u.imei}` : ""}${u.grade ? ` · Grade ${u.grade}` : ""}${margin ? " · margin scheme" : ""}` : null,
      // IMEI / serial of every serial-tracked unit (warranty); a used phone already shows its IMEI on its own line
      serials: u?.imei ? null : serialNote(l.serialNumbers),
      qty: qty.toString(), unit: r.unit,
      rateExc: s2(before.div(fct)), discExc: s2(discUnit.div(fct).mul(qty)),
      discLabel: l.lineDiscountType === "percentage" && D(l.lineDiscountValue).gt(0) ? `${Number(l.lineDiscountValue)}%` : null,
      discInc: as.noPrices ? null : lineDiscountInc(l),
      taxable: s2(margin ? new Decimal(0) : qty.mul(D(l.unitPriceExc))), taxRate: Number(l.taxRate),
      tax: s2(margin ? new Decimal(0) : qty.mul(D(l.unitTax))), amount: s2(D(l.lineTotal)),
      rateInc: s2(D(l.unitPriceInc)), margin,
    };
  });
  const sum = (k: "taxable" | "tax" | "amount" | "discExc") => lines.reduce((a, r) => a.plus(r[k]), new Decimal(0));
  // A bill discount since 2026-10-14 also lowers the tax (documents.ts computeTotals): taxable value and tax charged
  // are the line sums × the share kept. 1 for bills without one, and for older bills.
  const realTax = sale.lines.reduce((a, r) => a.plus(D(r.l.quantity).mul(D(r.l.unitTax))), new Decimal(0));
  // only a real bill discount lowers it: the stored VAT is rounded to the halala (28.00 incl. → 3.65, not 3.6522), and
  // reading that as a discount printed taxable 24.34 + VAT 3.65 = 27.99 on a 28.00 bill
  const keep = D(sale.discountAmount).abs().gt(0.004) && realTax.gt(0.0001) ? Decimal.min(D(sale.taxAmount).div(realTax), 1) : new Decimal(1);
  const taxSummary = (used?.hasMargin ? used.otherTax : sale.taxBreakup ?? []).map((t) => ({ component: t.component, rate: Number(t.rate), amount: String(t.amount) }));
  let taxCharged = used?.hasMargin ? used.otherTax.reduce((a, c) => a.plus(D(c.amount)), new Decimal(0)) : D(sale.taxAmount);
  // Saudi Arabia: a signed bill prints the VAT the signed invoice (and its QR) carries, to the halala (zatca/fit.ts)
  const signedTotals = signed[0] ? xmlTotals(signed[0].clearedXml ?? signed[0].xml) : null;
  let taxableCharged: Decimal | null = null;
  if (signedTotals && !used?.hasMargin) {
    taxCharged = D(signedTotals.vat); taxableCharged = D(signedTotals.taxable);
    if (taxSummary.length === 1) taxSummary[0]!.amount = taxCharged.toFixed(2);
  }
  const due = D(sale.grandTotal).minus(D(sale.paidTotal));

  const a = (addr as Array<typeof s.contactAddresses.$inferSelect>)[0];
  // ---- India: place of supply = the buyer's state, else the shop's; IGST when it is another state (documents.ts taxContextFor)
  const shopState = tw.india ? stateCode(sale.location?.stateCode) : null;
  const buyerState = tw.india ? stateCode(a?.stateCode ?? a?.state) : null;
  const supplyState = buyerState ?? shopState;
  const interState = tw.india && (taxSummary.some((t) => /igst/i.test(t.component)) || (!!buyerState && !!shopState && buyerState !== shopState));
  if (tw.india) for (const l of lines) Object.assign(l, gstSplit(D(l.tax), interState));
  const hsnSummary = tw.india ? hsnRows(lines, interState) : [];
  const rateSummary = rateRows(lines, keep, tw.india ? interState : null, taxableCharged && !used?.hasMargin ? { taxable: taxableCharged, tax: taxCharged } : null);
  const billingAddress = a ? [a.line1, a.line2, a.landmark, [a.city, a.state].filter(Boolean).join(", "), a.zipCode].filter(Boolean).join(", ") || null : null;
  const c = sale.customer;
  const words = amountInWords(sale.grandTotal, locale.currency);
  const settings = (b.settings as Record<string, Record<string, unknown>> | null)?.receipt ?? {};

  const z = tw.zatca ? zatcaSettings(b.settings) : null;
  return {
    kind: as.kind,
    status: as.status ?? (sale.status === "cancelled" ? "cancelled" : sale.status === "draft" ? "draft" : "final"),
    locale, tax: tw,
    seller: {
      name: b.name, logoUrl: b.logoUrl,
      branch: shop?.name && shop.name !== b.name ? shop.name : null,
      address: national || shop?.address || null,
      phone: phone(shop?.mobile), email: shop?.email ?? null,
      taxLabel: b.taxLabel1 || tw.number, taxNumber: b.taxNumber1 || null,
      thermalLine: sale.location ? [sale.location.name, sale.location.city, phone(sale.location.mobile)].filter(Boolean).join(" · ") : null,
      crn: z?.crn || null,
      otherIdLabel: b.taxNumber2 ? b.taxLabel2 || "Reg. no." : null, otherId: b.taxNumber2 || null,
      stateLabel: shopState ? stateLabel(shopState) : null,
    },
    title: lines.some((r) => D(r.tax).gt(0.004)) || b.taxNumber1 ? tw.invoiceTitle : "Invoice",
    number: sale.docNo ?? `#${sale.id}`,
    date: new Date(sale.docDate).toISOString(),
    dueDate: sale.dueDate ?? null,
    refs: [...(as.refs ?? []), ...lessAdvance(sale.meta), ...(z2?.pending && sale.status !== "cancelled" ? [{ label: "ZATCA", labelAr: "زاتكا", value: z2.pending }] : [])],
    reference: sale.referenceNo || null,
    tokenNo: sale.tokenNo ? String(sale.tokenNo) : null,
    orderType: sale.orderType ? sale.orderType.replace("_", " ") : null,
    customer: c && !c.isDefault ? {
      name: c.displayName, company: c.businessName && c.businessName !== c.displayName ? c.businessName : null,
      address: billingAddress, phone: phone(c.mobile),
      taxLabel: tw.number, taxNumber: c.taxNumber || null,
      stateLabel: buyerState ? stateLabel(buyerState) : null,
    } : null,
    partyRole: as.partyRole ?? "Bill to",
    // ZATCA: a buyer with a Saudi VAT no. gets a standard tax invoice (B2B), anyone else a simplified one (services/zatca.ts)
    // once signed, the kind it was signed as (B2B also by CR / other ID, export) — before that, by the VAT number
    saudiKind: tw.zatca && taxDoc ? (signed[0]?.kind === "standard" || signed[0]?.kind === "simplified" ? signed[0].kind : c && !c.isDefault && validSaudiVat(c.taxNumber) ? "standard" : "simplified") : null,
    placeOfSupply: supplyState ? stateLabel(supplyState) : null,
    interState,
    branch: sale.location?.name ?? null,
    preparedBy: sale.createdByName,
    paymentStatus: as.noPayments ? null : sale.status === "cancelled" ? "Cancelled" : due.gt(0.005) ? (D(sale.paidTotal).gt(0.005) ? "Partly paid" : "Unpaid") : "Paid",
    lines,
    totals: {
      itemCount: lines.length,
      qty: lines.reduce((acc, r) => acc.plus(r.qty), new Decimal(0)).toString(),
      subtotal: s2(D(sale.subtotal)), discount: s2(D(sale.discountAmount)),
      discountLabel: `Discount${sale.discountType === "percentage" ? ` (${Number(sale.discountValue)}%)` : ""}`,
      lineTaxable: s2(sum("taxable")), lineTax: s2(sum("tax")), lineDisc: s2(sum("discExc")), lineAmount: s2(sum("amount")),
      gst: tw.india ? { cgst: s2(lines.reduce((x, l) => x.plus(l.cgst ?? 0), new Decimal(0))), sgst: s2(lines.reduce((x, l) => x.plus(l.sgst ?? 0), new Decimal(0))), igst: s2(lines.reduce((x, l) => x.plus(l.igst ?? 0), new Decimal(0))) } : null,
      afterDiscount: keep.lt(0.99995) || !!taxableCharged, taxableCharged: s2(taxableCharged ?? sum("taxable").mul(keep)), taxCharged: s2(taxCharged),
      marginTotal: s2(lines.filter((r) => r.margin).reduce((acc, r) => acc.plus(r.amount), new Decimal(0))),
      shipping: s2(D(sale.shippingCharges)),
      otherCharges: (sale.otherCharges ?? []).filter((x) => Number(x.amount)).map((x) => ({ label: x.label || "Other charges", amount: s2(D(x.amount)) })),
      roundOff: s2(D(sale.roundOff)), grand: s2(D(sale.grandTotal)), paid: s2(D(sale.paidTotal)), due: s2(Decimal.max(due, 0)),
      saved: s2(youSaved(sale.meta, sale.discountAmount)),
    },
    taxSummary, hsnSummary, rateSummary,
    // a cancelled bill's payment and its refund cancel out: neither prints
    payments: sale.status === "cancelled" ? [] : sale.payments.map((p) => ({ date: new Date(p.p.paidAt).toISOString(), method: p.method ?? "Payment", reference: p.p.referenceNo, amount: s2(D(p.amount)) })),
    words,
    wordsAr: ARABIC_WORDS_COUNTRIES.has(country.code) ? amountInWordsAr(sale.grandTotal, locale.currency) : null,
    notes: sale.notes || null,
    loyalty: as.kind === "sale_invoice" || as.kind === "pos_bill" || as.kind === "repair_receipt" ? await printLoyalty(session, db, sale) : null,
    repairNote,
    marginNote: used?.hasMargin ? MARGIN_SCHEME_NOTE : null,
    irn,
    zatcaUuid: z2 && !z2.pending && sale.status !== "cancelled" ? signed[0]!.uuid : null,
    // a cancelled bill is no tax invoice: no ZATCA / e-invoice QR on its copy
    qr: sale.status !== "cancelled" && qrSvg && qrText ? { kind: zatcaText ? "zatca" : "irn", svg: qrSvg, text: qrText } : null,
    footer: typeof settings.footer === "string" ? settings.footer : null,
    source: { id: sale.id, locationId: sale.locationId ?? null, frozen: (sale.meta as Record<string, unknown> | null)?.print ?? null },
    flags: {
      showHsn: lines.some((r) => r.hsn),
      showDisc: lines.some((r) => D(r.discExc).gt(0.004)),
      showTax: lines.some((r) => D(r.tax).gt(0.004)),
      noPrices: !!as.noPrices,
    },
  };
}

/** CGST + SGST halves (SGST takes the odd paisa) inside a state, IGST across states. */
export function gstSplit(tax: Decimal, interState: boolean): GstSplit {
  if (interState) return { cgst: "0.00", sgst: "0.00", igst: s2(tax) };
  const cgst = tax.div(2).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return { cgst: s2(cgst), sgst: s2(tax.minus(cgst)), igst: "0.00" };
}

/** India: taxable value and tax per HSN and rate (margin-scheme lines left out), as GSTR-1 table 12 asks. */
export function hsnRows(lines: Array<Pick<PrintLine, "hsn" | "taxRate" | "taxable" | "tax" | "margin">>, interState: boolean): PrintDoc["hsnSummary"] {
  const m = new Map<string, { hsn: string; rate: number; taxable: Decimal; tax: Decimal }>();
  for (const l of lines) {
    if (l.margin) continue;
    const k = `${l.hsn ?? ""}|${l.taxRate}`;
    const row = m.get(k) ?? { hsn: l.hsn ?? "—", rate: l.taxRate, taxable: new Decimal(0), tax: new Decimal(0) };
    row.taxable = row.taxable.plus(l.taxable); row.tax = row.tax.plus(l.tax);
    m.set(k, row);
  }
  return [...m.values()].map((r) => ({ hsn: r.hsn, rate: r.rate, taxable: s2(r.taxable), tax: s2(r.tax), ...gstSplit(r.tax, interState) }));
}

/**
 * Taxable value and tax per rate (0% too; margin-scheme lines left out), each × `keep`, the share a bill discount
 * leaves. One rate and the signed totals known (Saudi Arabia): the row is those, to the halala. `interState` null =
 * not India (no GST split).
 */
export function rateRows(lines: Array<Pick<PrintLine, "taxRate" | "taxable" | "tax" | "margin">>, keep: Decimal, interState: boolean | null, exact: { taxable: Decimal; tax: Decimal } | null): NonNullable<PrintDoc["rateSummary"]> {
  const m = new Map<number, { taxable: Decimal; tax: Decimal }>();
  for (const l of lines) {
    if (l.margin) continue;
    const row = m.get(l.taxRate) ?? { taxable: new Decimal(0), tax: new Decimal(0) };
    row.taxable = row.taxable.plus(l.taxable); row.tax = row.tax.plus(l.tax);
    m.set(l.taxRate, row);
  }
  const rows = [...m.entries()].sort((a, b) => a[0] - b[0]);
  return rows.map(([rate, r]) => {
    const taxable = exact && rows.length === 1 ? exact.taxable : r.taxable.mul(keep);
    const tax = (exact && rows.length === 1 ? exact.tax : r.tax.mul(keep)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return { rate, taxable: s2(taxable), tax: s2(tax), ...(interState == null ? {} : gstSplit(tax, interState)) };
  });
}

/**
 * The Saudi national address on one line: an Arabic address reads with Arabic commas and "الرقم الإضافي", a district
 * that is also the city prints once, and tatweel (ـ) typed to stretch letters is dropped.
 */
export function nationalLine(na: { building?: string | null; street?: string | null; district?: string | null; city?: string | null; postalZone?: string | null; additional?: string | null }): string {
  const clean = (v?: string | null) => (v ?? "").replace(/\u0640/g, "").replace(/\s+/g, " ").trim();
  const street = clean(na.street);
  const parts = [na.building && street ? `${clean(na.building)} ${street}` : street, clean(na.district), clean(na.city), clean(na.postalZone)].filter(Boolean);
  const out = parts.filter((p, i) => parts.indexOf(p) === i);
  const ar = /[\u0600-\u06FF]/.test(out.join(""));
  const extra = clean(na.additional);
  if (extra) out.push(ar ? `الرقم الإضافي ${extra}` : `Additional no. ${extra}`);
  return out.join(ar ? "، " : ", ");
}

/** modules/loyalty.md §10: "You used 300 points, earned 2 · balance 1,302" — a final bill with points, when the business prints them. */
export async function printLoyalty(session: Session, db: Parameters<typeof billLoyalty>[0], sale: { id: number; status: string }): Promise<PrintLoyalty | null> {
  if (sale.status !== "final" || !can(session, "loyalty.view")) return null;
  if (!loyaltySettings(session.business!.settings as Record<string, unknown>).printOnBill) return null;
  const r = await billLoyalty(db, session.business!.id, sale.id);
  const l = r && { used: r.used, earned: r.earned ?? "0", balance: r.balance };
  return l && loyaltyWords(l) ? l : null;
}
