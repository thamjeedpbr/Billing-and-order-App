import "server-only";
import Decimal from "decimal.js";
import QRCode from "qrcode";
import { desc, eq } from "drizzle-orm";
import type { Session } from "@/lib/auth/session";
import { getDb, schema as s } from "@/lib/db/client";
import { getSale } from "@/lib/services/sales";
import { publicShop } from "@/lib/services/public-docs";
import { repairBillNote } from "@/lib/services/repair";
import { MARGIN_SCHEME_NOTE, usedInvoiceInfo } from "@/lib/services/used-devices";
import { storedPriceMode } from "@/lib/services/documents";
import { sellerAddressFor, zatcaSettings } from "@/lib/services/zatca";
import { einvoiceMetaOf } from "@/lib/services/einvoice";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { serialNote } from "@/lib/serials";
import { taxWords } from "@/lib/tax-system";
import { displayTimeZone } from "@/lib/format";
import { zatcaTlv } from "@/lib/zatca";
import { amountInWords, amountInWordsAr } from "@/lib/words";
import { ARABIC_WORDS_COUNTRIES, type PrintLine, type PrintLocale, type SalePrintDoc } from "../doc";
import { printFormat } from "../format";

const D = (v: string | number | null | undefined) => new Decimal(v || 0);
const s2 = (v: Decimal) => v.toFixed(2);

/**
 * A final sale as a PrintDoc. POS bills (and kitchen / token orders billed at the counter) are
 * `pos_bill`; invoices made in the table view are `sale_invoice`. Null when the sale doesn't exist, isn't the
 * user's to see, or isn't final (an open sales order prints its token slip instead). The maths is the A4 invoice's (docs/33 P0: same print as before): rates shown
 * before tax and before discount, so Rate × Qty − Disc = Taxable value, + Tax = Amount.
 */
export async function buildSalePrintDoc(session: Session, id: number): Promise<SalePrintDoc | null> {
  const b = session.business!;
  const sale = await getSale(session, id);
  if (!sale || sale.status !== "final") return null;
  const db = await getDb();
  const tw = taxWords(b);
  const country = businessCountry(b);
  const locale: PrintLocale = {
    currency: (b.currencyCode || country.currencyCode || "INR").toUpperCase(),
    symbol: b.currencySymbol || country.currencySymbol,
    placement: b.currencyPlacement === "after" ? "after" : "before",
    timeZone: b.timeZone || displayTimeZone(),
  };
  const f = printFormat(locale);
  const phone = (v: string | null | undefined) => (v ? showPhone(v, country) : null);

  const [used, repairNote, shop, addr, own, signed] = await Promise.all([
    usedInvoiceInfo(db, b.id, sale.id),
    sale.subType === "repair" ? repairBillNote(db, b.id, sale.id) : Promise.resolve(null),
    publicShop(b.id, { locationId: sale.locationId }),
    sale.contactId ? db.select().from(s.contactAddresses).where(eq(s.contactAddresses.contactId, sale.contactId)).orderBy(desc(s.contactAddresses.isDefaultBilling), s.contactAddresses.id).limit(1) : Promise.resolve([]),
    tw.zatca && sale.locationId ? db.select({ zatcaAddress: s.locations.zatcaAddress }).from(s.locations).where(eq(s.locations.id, sale.locationId)) : Promise.resolve([]),
    // Saudi Arabia: Phase 2 QR (hash, signature, key) once the bill is signed (services/zatca.ts), else Phase 1 (lib/zatca/qr.ts)
    tw.zatca ? db.select({ qr: s.zatcaDocuments.qr }).from(s.zatcaDocuments).where(eq(s.zatcaDocuments.documentId, sale.id)) : Promise.resolve([]),
  ]);
  const isPos = sale.subType === "pos" || !!sale.tokenNo || !!sale.orderType;

  // ---- QR: ZATCA (Saudi Arabia) or the IRP's signed QR (India e-invoice; a cancelled IRN no longer prints)
  const zatcaText = signed[0]?.qr ?? (tw.zatca && b.taxNumber1 ? zatcaTlv({ seller: b.name, vatNumber: b.taxNumber1, time: new Date(sale.docDate), total: sale.grandTotal, vat: sale.taxAmount }) : null);
  const einv = tw.india ? einvoiceMetaOf(sale.meta) : null;
  const irn = einv?.status === "generated" && einv.irn ? { irn: einv.irn, ackNo: einv.ackNo ?? null, ackDate: einv.ackDate ?? null, ewbNo: einv.ewbNo ?? null, ewbValidTill: einv.ewbValidTill ?? null } : null;
  const qrText = zatcaText ?? (irn ? einv!.signedQr ?? null : null);
  const qrSvg = qrText ? await QRCode.toString(qrText, { type: "svg", margin: 1, errorCorrectionLevel: qrText.length > 600 ? "L" : "M" }) : null;

  // ---- seller: Saudi Arabia prints the national address the signed invoice carries (services/zatca.ts sellerAddressFor)
  const na = tw.zatca ? sellerAddressFor(zatcaSettings(b.settings), own[0]?.zatcaAddress) : null;
  const national = na ? [na.building && na.street ? `${na.building} ${na.street}` : na.street, na.district, na.city, na.postalZone, na.additional && `Additional no. ${na.additional}`].filter(Boolean).join(", ") : "";

  // ---- lines
  const lines: PrintLine[] = sale.lines.map((r) => {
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
      name: `${r.productName}${r.variationName !== "DEFAULT" ? ` - ${r.variationName}` : ""}`,
      note: l.note, sku: r.sku, hsn: r.hsn,
      usedNote: u ? `Used device${u.imei ? ` · IMEI ${u.imei}` : ""}${u.grade ? ` · Grade ${u.grade}` : ""}${margin ? " · margin scheme" : ""}` : null,
      // IMEI / serial of every serial-tracked unit (warranty); a used phone already shows its IMEI on its own line
      serials: u?.imei ? null : serialNote(l.serialNumbers),
      qty: qty.toString(), unit: r.unit,
      rateExc: s2(before.div(fct)), discExc: s2(discUnit.div(fct).mul(qty)),
      discLabel: l.lineDiscountType === "percentage" && D(l.lineDiscountValue).gt(0) ? `${Number(l.lineDiscountValue)}%` : null,
      taxable: s2(margin ? new Decimal(0) : qty.mul(D(l.unitPriceExc))), taxRate: Number(l.taxRate),
      tax: s2(margin ? new Decimal(0) : qty.mul(D(l.unitTax))), amount: s2(D(l.lineTotal)),
      rateInc: s2(D(l.unitPriceInc)), margin,
    };
  });
  const sum = (k: "taxable" | "tax" | "amount" | "discExc") => lines.reduce((a, r) => a.plus(r[k]), new Decimal(0));
  // A bill discount since 2026-10-14 also lowers the tax (documents.ts computeTotals): taxable value and tax charged
  // are the line sums × the share kept. 1 for bills without one, and for older bills.
  const realTax = sale.lines.reduce((a, r) => a.plus(D(r.l.quantity).mul(D(r.l.unitTax))), new Decimal(0));
  const keep = realTax.gt(0.0001) ? Decimal.min(D(sale.taxAmount).div(realTax), 1) : new Decimal(1);
  const taxSummary = (used?.hasMargin ? used.otherTax : sale.taxBreakup ?? []).map((t) => ({ component: t.component, rate: Number(t.rate), amount: String(t.amount) }));
  const taxCharged = used?.hasMargin ? used.otherTax.reduce((a, c) => a.plus(D(c.amount)), new Decimal(0)) : D(sale.taxAmount);
  const due = D(sale.grandTotal).minus(D(sale.paidTotal));

  const a = (addr as Array<typeof s.contactAddresses.$inferSelect>)[0];
  const billingAddress = a ? [a.line1, a.line2, a.landmark, [a.city, a.state].filter(Boolean).join(", "), a.zipCode].filter(Boolean).join(", ") || null : null;
  const c = sale.customer;
  const words = amountInWords(sale.grandTotal, locale.currency);
  const settings = (b.settings as Record<string, Record<string, unknown>> | null)?.receipt ?? {};

  return {
    kind: isPos ? "pos_bill" : "sale_invoice",
    status: "final",
    locale, tax: tw,
    seller: {
      name: b.name, logoUrl: b.logoUrl,
      branch: shop?.name && shop.name !== b.name ? shop.name : null,
      address: national || shop?.address || null,
      phone: phone(shop?.mobile), email: shop?.email ?? null,
      taxLabel: b.taxLabel1 || tw.number, taxNumber: b.taxNumber1 || null,
      thermalLine: sale.location ? [sale.location.name, sale.location.city, phone(sale.location.mobile)].filter(Boolean).join(" · ") : null,
    },
    title: lines.some((r) => D(r.tax).gt(0.004)) || b.taxNumber1 ? tw.invoiceTitle : "Invoice",
    number: sale.docNo ?? `#${sale.id}`,
    date: f.day(sale.docDate),
    dateTime: f.dateTime(sale.docDate),
    dueDate: sale.dueDate ? f.day(sale.dueDate) : null,
    reference: sale.referenceNo || null,
    tokenNo: sale.tokenNo ? String(sale.tokenNo) : null,
    orderType: sale.orderType ? sale.orderType.replace("_", " ") : null,
    customer: c && !c.isDefault ? {
      name: c.displayName, company: c.businessName && c.businessName !== c.displayName ? c.businessName : null,
      address: billingAddress, phone: phone(c.mobile),
      taxLabel: tw.number, taxNumber: c.taxNumber || null,
    } : null,
    branch: sale.location?.name ?? null,
    preparedBy: sale.createdByName,
    paymentStatus: due.gt(0.005) ? (D(sale.paidTotal).gt(0.005) ? "Partly paid" : "Unpaid") : "Paid",
    lines,
    totals: {
      itemCount: lines.length,
      qty: lines.reduce((acc, r) => acc.plus(r.qty), new Decimal(0)).toString(),
      subtotal: s2(D(sale.subtotal)), discount: s2(D(sale.discountAmount)),
      discountLabel: `Discount${sale.discountType === "percentage" ? ` (${Number(sale.discountValue)}%)` : ""}`,
      lineTaxable: s2(sum("taxable")), lineTax: s2(sum("tax")), lineDisc: s2(sum("discExc")), lineAmount: s2(sum("amount")),
      afterDiscount: keep.lt(0.99995), taxableCharged: s2(sum("taxable").mul(keep)), taxCharged: s2(taxCharged),
      marginTotal: s2(lines.filter((r) => r.margin).reduce((acc, r) => acc.plus(r.amount), new Decimal(0))),
      shipping: s2(D(sale.shippingCharges)),
      otherCharges: (sale.otherCharges ?? []).filter((x) => Number(x.amount)).map((x) => ({ label: x.label || "Other charges", amount: s2(D(x.amount)) })),
      roundOff: s2(D(sale.roundOff)), grand: s2(D(sale.grandTotal)), paid: s2(D(sale.paidTotal)), due: s2(Decimal.max(due, 0)),
    },
    taxSummary,
    payments: sale.payments.map((p) => ({ date: f.day(p.p.paidAt), method: p.method ?? "Payment", reference: p.p.referenceNo, amount: s2(D(p.amount)) })),
    words,
    wordsAr: ARABIC_WORDS_COUNTRIES.has(country.code) ? amountInWordsAr(sale.grandTotal, locale.currency) : null,
    notes: sale.notes || null,
    repairNote,
    marginNote: used?.hasMargin ? MARGIN_SCHEME_NOTE : null,
    irn,
    qr: qrSvg ? { kind: zatcaText ? "zatca" : "irn", svg: qrSvg } : null,
    footer: typeof settings.footer === "string" ? settings.footer : null,
    flags: {
      showHsn: lines.some((r) => r.hsn),
      showDisc: lines.some((r) => D(r.discExc).gt(0.004)),
      showTax: lines.some((r) => D(r.tax).gt(0.004)),
    },
  };
}
