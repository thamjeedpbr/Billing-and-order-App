/**
 * A sample document for the template preview when the business has no bill yet (Settings › Print templates).
 * Two lines, one discounted, tax by the business's own words; pure, so the client editor can build it.
 */
import type { TaxWords } from "@/lib/tax-system";
import type { DocKind, PrintDoc, PrintLocale } from "./doc";

export function sampleDoc(tax: TaxWords, locale: PrintLocale, seller: { name: string; taxNumber?: string | null; logoUrl?: string | null }, kind: DocKind = "sale_invoice"): PrintDoc {
  const india = tax.india;
  const rate = india ? 18 : tax.country === "AE" ? 5 : tax.system === "none" ? 0 : 15;
  const tax1 = (1000 * rate) / 100, tax2 = (450 * rate) / 100;
  const t = (n: number) => n.toFixed(2);
  const split = (x: number) => (india ? { cgst: t(x / 2), sgst: t(x / 2), igst: "0.00" } : {});
  const grand = 1000 + tax1 + 450 + tax2;
  // Saudi: a counter bill (thermal) is the usual cash sale — a simplified tax invoice to a customer with no VAT no.
  const simplified = tax.zatca && kind === "pos_bill";
  return {
    kind, status: "final", locale, tax,
    seller: { name: seller.name, logoUrl: seller.logoUrl ?? null, address: "Building 1, Main Street, City", phone: "+00 000 0000", email: "shop@example.com", taxLabel: tax.number, taxNumber: seller.taxNumber || "000000000000000", thermalLine: "Main branch", crn: tax.zatca ? "1010000000" : null, stateLabel: india ? "32-Kerala" : null },
    title: tax.invoiceTitle, number: "INV-0001", date: new Date().toISOString(), dueDate: null, reference: null, refs: kind === "credit_note" ? [{ label: "Original invoice", labelAr: "الفاتورة الأصلية", value: "INV-0000" }] : [],
    customer: { name: "Sample Customer", company: "Sample Trading Co.", address: "Street 2, City", phone: "+00 000 1111", taxLabel: tax.number, taxNumber: simplified ? null : tax.zatca ? "310000000000003" : india ? "32ABCDE1234F1Z5" : "100000000000003", stateLabel: india ? "32-Kerala" : null },
    partyRole: "Bill to", branch: "Main branch", preparedBy: "Staff", paymentStatus: "Paid",
    saudiKind: tax.zatca ? (simplified ? "simplified" : "standard") : null, placeOfSupply: india ? "32-Kerala" : null, interState: false,
    lines: [
      { id: 1, name: "Sample item A", category: "Category 1", sku: "A-100", hsn: india ? "8517" : null, qty: "2", unit: "pcs", rateExc: "500.00", discExc: "0.00", taxable: "1000.00", taxRate: rate, tax: t(tax1), amount: t(1000 + tax1), rateInc: t((1000 + tax1) / 2), margin: false, ...split(tax1) },
      { id: 2, name: "Sample item B", category: "Category 2", note: "Colour: blue", sku: "B-200", hsn: india ? "8473" : null, qty: "1", unit: "pcs", rateExc: "500.00", discExc: "50.00", discLabel: "10%", taxable: "450.00", taxRate: rate, tax: t(tax2), amount: t(450 + tax2), rateInc: t(450 + tax2), margin: false, ...split(tax2) },
    ],
    totals: { itemCount: 2, qty: "3", subtotal: t(grand), discount: "0.00", discountLabel: "Discount", lineTaxable: "1450.00", lineTax: t(tax1 + tax2), lineDisc: "50.00", lineAmount: t(grand), afterDiscount: false, taxableCharged: "1450.00", taxCharged: t(tax1 + tax2), marginTotal: "0.00", shipping: "0.00", otherCharges: [], roundOff: "0.00", grand: t(grand), paid: t(grand), due: "0.00", gst: india ? { cgst: t((tax1 + tax2) / 2), sgst: t((tax1 + tax2) / 2), igst: "0.00" } : null },
    taxSummary: rate ? (india ? [{ component: "CGST", rate: rate / 2, amount: t((tax1 + tax2) / 2) }, { component: "SGST", rate: rate / 2, amount: t((tax1 + tax2) / 2) }] : [{ component: tax.tax, rate, amount: t(tax1 + tax2) }]) : [],
    hsnSummary: india ? [{ hsn: "8517", rate, taxable: "1000.00", tax: t(tax1), ...split(tax1) } as PrintDoc["hsnSummary"][number], { hsn: "8473", rate, taxable: "450.00", tax: t(tax2), ...split(tax2) } as PrintDoc["hsnSummary"][number]] : [],
    rateSummary: [{ rate, taxable: "1450.00", tax: t(tax1 + tax2), ...split(tax1 + tax2) }],
    payments: [{ date: new Date().toISOString(), method: "Cash", amount: t(grand) }],
    words: "Sample amount in words", wordsAr: tax.zatca || tax.country === "AE" ? "فقط مبلغ تجريبي لا غير" : null,
    notes: null, repairNote: null, marginNote: null, irn: null,
    qr: tax.zatca ? { kind: "zatca", svg: QR_SAMPLE } : null,
    footer: null, flags: { showHsn: india, showDisc: true, showTax: rate > 0 },
  };
}

/** A placeholder QR picture (not a real code) for the sample. */
const QR_SAMPLE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21" shape-rendering="crispEdges"><rect width="21" height="21" fill="#fff"/><path d="M0 0h7v7H0zM14 0h7v7h-7zM0 14h7v7H0z" fill="#000"/><path d="M1 1h5v5H1zM15 1h5v5h-5zM1 15h5v5H1z" fill="#fff"/><path d="M2 2h3v3H2zM16 2h3v3h-3zM2 16h3v3H2zM9 1h1v2H9zM11 3h2v1h-2zM8 8h5v1H8zM9 10h3v3H9zM14 9h2v2h-2zM16 12h3v1h-3zM8 15h2v2H8zM12 14h1v4h-1zM14 16h4v1h-4zM17 18h3v2h-3z" fill="#000"/></svg>`;
