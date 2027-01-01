/**
 * Country rules every template shares (docs/33 §2): the heading a document prints, the Arabic words for the
 * bilingual templates, which QR goes on it, which words. Templates only arrange; they ask these.
 */
import type { DocKind, PrintDoc, PrintLine } from "@/lib/print/doc";
import { headingFor, label, type TemplateSettings } from "@/lib/print/settings";
import { fillPlaceholders, sanitizeHtml } from "@/lib/print/html";
import { printFormat } from "@/lib/print/format";

type H = { en: string; ar: string };

/** Headings of the documents that are not tax invoices. */
const PLAIN: Partial<Record<DocKind, H>> = {
  quotation: { en: "Quotation", ar: "عرض سعر" },
  sales_order: { en: "Sales Order", ar: "أمر بيع" },
  delivery_note: { en: "Delivery Note", ar: "إشعار تسليم" },
  payment_receipt: { en: "Payment Receipt", ar: "إيصال دفع" },
  purchase_order: { en: "Purchase Order", ar: "أمر شراء" },
  goods_received: { en: "Goods Received Note", ar: "إشعار استلام بضاعة" },
  purchase_return: { en: "Purchase Return", ar: "مرتجع مشتريات" },
  repair_job_card: { en: "Job Card", ar: "بطاقة عمل" },
  repair_receipt: { en: "Repair Receipt", ar: "إيصال صيانة" },
  rental_agreement: { en: "Rental Agreement", ar: "عقد تأجير" },
  used_buy_slip: { en: "Purchase Slip", ar: "إيصال شراء" },
  customer_statement: { en: "Statement of Account", ar: "كشف حساب" },
  account_statement: { en: "Account Statement", ar: "كشف حساب" },
  payslip: { en: "Payslip", ar: "قسيمة راتب" },
  register_close: { en: "Register Closing", ar: "إغلاق الصندوق" },
  kot: { en: "Kitchen Order", ar: "طلب المطبخ" },
};

const taxed = (d: PrintDoc) => d.flags.showTax || !!d.seller.taxNumber;

/** The heading the document's country asks for, before a company's own wording. */
/** "Invoice no." / "Quotation no." / …: what the number is called on this kind. */
export function numberLabelOf(k: DocKind): string {
  const m: Partial<Record<DocKind, string>> = { quotation: "Quotation no.", sales_order: "Order no.", purchase_order: "Order no.", credit_note: "Note no.", debit_note: "Note no.", delivery_note: "Delivery note no.", goods_received: "GRN no.", purchase_return: "Return no.", payment_receipt: "Receipt no." };
  return m[k] ?? "Invoice no.";
}

export function countryHeading(d: PrintDoc): H {
  const k = d.kind;
  if (PLAIN[k]) return PLAIN[k]!;
  const note = k === "credit_note" || k === "debit_note";
  if (d.tax.zatca) {
    // ZATCA: standard (B2B) or simplified (B2C) — invoices and their notes say which
    const simple = d.saudiKind !== "standard";
    if (k === "credit_note") return simple ? { en: "Simplified Credit Note", ar: "إشعار دائن مبسط" } : { en: "Credit Note", ar: "إشعار دائن" };
    // ZATCA 386: an advance received before the bill (services/advance-post.ts)
    if (k === "advance_invoice") return simple ? { en: "Simplified Tax Invoice — Advance Payment", ar: "فاتورة ضريبية مبسطة - دفعة مقدمة" } : { en: "Tax Invoice — Advance Payment", ar: "فاتورة ضريبية - دفعة مقدمة" };
    if (k === "debit_note") return simple ? { en: "Simplified Debit Note", ar: "إشعار مدين مبسط" } : { en: "Debit Note", ar: "إشعار مدين" };
    return simple ? { en: "Simplified Tax Invoice", ar: "فاتورة ضريبية مبسطة" } : { en: "Tax Invoice", ar: "فاتورة ضريبية" };
  }
  if (d.tax.india) {
    if (note) return k === "credit_note" ? { en: "Credit Note", ar: "إشعار دائن" } : { en: "Debit Note", ar: "إشعار مدين" };
    // no GST charged (composition, exempt goods): a bill of supply, not a tax invoice
    return d.flags.showTax ? { en: "Tax Invoice", ar: "فاتورة ضريبية" } : { en: "Bill of Supply", ar: "فاتورة توريد" };
  }
  if (note) return k === "credit_note" ? { en: d.tax.system === "vat" ? "Tax Credit Note" : "Credit Note", ar: "إشعار دائن" } : { en: d.tax.system === "vat" ? "Tax Debit Note" : "Debit Note", ar: "إشعار مدين" };
  if (k === "advance_invoice") return { en: "Advance Tax Invoice", ar: "فاتورة دفعة مقدمة" };
  return taxed(d) && d.tax.system !== "none" ? { en: "Tax Invoice", ar: "فاتورة ضريبية" } : { en: "Invoice", ar: "فاتورة" };
}

/** What prints at the top: the company's heading for this kind, else the country's. Arabic only when the template is bilingual / Arabic. */
export function heading(d: PrintDoc, s: TemplateSettings): { en: string; ar: string | null } {
  const h = headingFor(s, d.kind, countryHeading(d));
  // a Saudi tax document carries its Arabic heading whatever the template's language (ZATCA)
  return { en: h.en, ar: s.style.language === "en" && !d.tax.zatca ? null : h.ar };
}

/** The QR the document prints, per the template's choice. */
export function qrOf(d: PrintDoc, s: TemplateSettings) {
  if (!d.qr || s.qr.kind === "none") return null;
  if (s.qr.kind === "auto" || s.qr.kind === d.qr.kind) return d.qr;
  return null;
}
export const QR_MM = { small: 22, normal: 28, large: 36 } as const;

/** Under an item on a receipt: "Price 100.00 · Discount 10% −20.00" (the price before it, then what came off the line). */
export function lineDiscountText(d: NonNullable<PrintLine["discInc"]>, ar = false): string {
  return `${ar ? "Price / السعر" : "Price"} ${d.price} · ${ar ? "Discount / الخصم" : "Discount"}${d.label ? ` ${d.label}` : ""} −${d.off}`;
}

/** Words lines: English, Arabic or both, as the template says and the document has. */
export function wordsOf(d: PrintDoc, s: TemplateSettings) {
  const w = s.totals.words;
  const ar = (w === "ar" || w === "both") && d.wordsAr ? d.wordsAr : null;
  // Arabic asked for but the country has none: the English words still print
  return { en: w === "en" || w === "both" || (w === "ar" && !ar) ? d.words : null, ar };
}

/** EN + AR label pairs for the bilingual templates (Saudi boxed); `label()` lets a company reword the English. */
export const AR = {
  number: "رقم الفاتورة", date: "تاريخ الإصدار", supplyDate: "تاريخ التوريد", due: "تاريخ الاستحقاق", reference: "المرجع",
  seller: "البائع", buyer: "المشتري", name: "الاسم", vat: "الرقم الضريبي", crn: "السجل التجاري", address: "العنوان", phone: "الهاتف",
  item: "الصنف", qty: "الكمية", unitPrice: "سعر الوحدة", discount: "الخصم", taxable: "المبلغ الخاضع للضريبة", taxRate: "نسبة الضريبة",
  taxAmount: "مبلغ الضريبة", total: "المجموع", subtotal: "الإجمالي قبل الضريبة", totalVat: "إجمالي ضريبة القيمة المضافة",
  grand: "الإجمالي شامل الضريبة", paid: "المدفوع", due_amount: "المتبقي", words: "المبلغ كتابة", notes: "ملاحظات",
  signature: "التوقيع", originalInvoice: "الفاتورة الأصلية", reason: "سبب الإصدار", branch: "الفرع", cashier: "الكاشير", payment: "الدفع",
} as const;
export type ArKey = keyof typeof AR;

export { label };

/** Density → base font size (px) and cell padding. */
export const DENSITY = { compact: { font: 10.5, pad: 4 }, normal: { font: 11.5, pad: 6 }, large: { font: 12.5, pad: 7 } } as const;

/** Seller name lines: the company's English / Arabic names from the template header, else the business name. */
export function sellerNames(d: PrintDoc, s: TemplateSettings) {
  return { en: s.header.nameEn || d.seller.name, ar: s.style.language === "en" ? null : s.header.nameAr || null };
}

/** The company's own header / footer HTML, cleaned, with `{{name}}`, `{{logo}}`, `{{number}}`… filled in. */
export function customHtml(d: PrintDoc, s: TemplateSettings, which: "header" | "footer"): string | null {
  const raw = which === "header" ? (s.header.mode === "html" ? s.header.html : null) : s.footer.html;
  if (!raw?.trim()) return null;
  const sl = d.seller;
  const n = sellerNames(d, { ...s, style: { ...s.style, language: "bilingual" } });
  const h = headingFor(s, d.kind, countryHeading(d));
  const f = printFormat(d.locale, s.dateFormat);
  return fillPlaceholders(sanitizeHtml(raw), {
    name: n.en, name_ar: n.ar, branch: sl.branch, address: sl.address, phone: sl.phone, email: sl.email,
    tax_label: sl.taxLabel, tax_no: sl.taxNumber, cr_no: sl.crn || sl.otherId, logo: s.header.logoUrl || sl.logoUrl,
    title: h.en, title_ar: h.ar, number: d.number, // the shell's head (job cards, payslips…) has no number or date of its own
    date: !d.date ? "" : d.kind === "pos_bill" ? f.dateTime(d.date) : f.day(d.date), customer: d.customer?.name,
  });
}
