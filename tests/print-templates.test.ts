import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SalePrintDoc } from "@/lib/print/doc";
import type { TaxWords } from "@/lib/tax-system";
import { printFormat } from "@/lib/print/format";
import { A4Standard } from "@/components/print/templates/a4-standard";
import { T80Standard } from "@/components/print/templates/t80-standard";

/** docs/33 P0: the standard templates print each country's own words and labels, never India's elsewhere. */
const IN: TaxWords = { system: "gst", country: "IN", uae: false, tax: "GST", number: "GSTIN", india: true, invoiceTitle: "Tax Invoice", returnName: "GSTR-3B", zatca: false };
const SA: TaxWords = { system: "vat", country: "SA", uae: false, tax: "VAT", number: "VAT no.", india: false, invoiceTitle: "Tax Invoice · فاتورة ضريبية", returnName: "VAT return", zatca: true };

function doc(tax: TaxWords, over: Partial<SalePrintDoc> = {}): SalePrintDoc {
  const sa = tax.country === "SA";
  return {
    kind: "sale_invoice", status: "final", tax,
    locale: sa ? { currency: "SAR", symbol: "﷼", placement: "before", timeZone: "Asia/Riyadh" } : { currency: "INR", symbol: "₹", placement: "before", timeZone: "Asia/Kolkata" },
    seller: { name: "Shop", taxLabel: tax.number, taxNumber: sa ? "300000000000003" : "29ABCDE1234F1Z5", thermalLine: "Main" },
    title: tax.invoiceTitle, number: "INV-1", date: "01 Dec 2026", dateTime: "01 Dec 2026, 10:42 am",
    customer: { name: "Acme", taxLabel: tax.number, taxNumber: "CUST-TAX-1" }, branch: "Main", preparedBy: "Asha", paymentStatus: "Paid",
    lines: [{ id: 1, name: "Phone", qty: "1", rateExc: "100000.00", discExc: "0.00", taxable: "100000.00", taxRate: 15, tax: "15000.00", amount: "115000.00", rateInc: "115000.00", margin: false }],
    totals: { itemCount: 1, qty: "1", subtotal: "115000.00", discount: "0.00", discountLabel: "Discount", lineTaxable: "100000.00", lineTax: "15000.00", lineDisc: "0.00", lineAmount: "115000.00", afterDiscount: false, taxableCharged: "100000.00", taxCharged: "15000.00", marginTotal: "0.00", shipping: "0.00", otherCharges: [], roundOff: "0.00", grand: "115000.00", paid: "115000.00", due: "0.00" },
    taxSummary: [{ component: tax.tax, rate: 15, amount: "15000.00" }], payments: [{ date: "01 Dec 2026", method: "Cash", amount: "115000.00" }],
    words: sa ? "One Hundred Fifteen Thousand Saudi Riyals Only" : "Rupees One Lakh Fifteen Thousand Only",
    wordsAr: sa ? "فقط مائة وخمسة عشر ألف ريال سعودي لا غير" : null,
    qr: sa ? { kind: "zatca", svg: "<svg data-qr></svg>" } : null,
    flags: { showHsn: false, showDisc: false, showTax: true },
    ...over,
  };
}
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe("a4.standard", () => {
  it("India: GSTIN, GST column, lakh grouping, rupee words", () => {
    const h = html(createElement(A4Standard, { doc: doc(IN) }));
    expect(h).toContain("GSTIN: CUST-TAX-1");
    expect(h).toMatch(/>GST<\/th>/);
    expect(h).toContain("₹1,15,000.00");
    expect(h).toContain("Rupees One Lakh");
  });
  it("Saudi Arabia: VAT labels, international grouping, Arabic words and the QR — nothing Indian", () => {
    const h = html(createElement(A4Standard, { doc: doc(SA) }));
    expect(h).toContain("VAT no.: CUST-TAX-1");
    expect(h).toMatch(/>VAT<\/th>/);
    expect(h).toContain("115,000.00");
    expect(h).toContain("Saudi Riyals");
    expect(h).toContain("فقط مائة");
    expect(h).toContain("فاتورة ضريبية");
    expect(h).toContain("data-qr");
    for (const india of ["GSTIN", ">GST<", "Rupees", "1,15,000"]) expect(h).not.toContain(india);
  });
});

describe("t80.standard", () => {
  it("Saudi Arabia prints the simplified-invoice heading and the QR", () => {
    const h = html(createElement(T80Standard, { doc: doc(SA, { kind: "pos_bill", customer: null }) }));
    expect(h).toContain("Simplified Tax Invoice");
    expect(h).toContain("data-qr");
    expect(h).toContain("01 Dec 2026, 10:42 am");
  });
  it("the shop's footer, else the stock line", () => {
    expect(html(createElement(T80Standard, { doc: doc(IN, { footer: "Come back soon" }) }))).toContain("Come back soon");
    const h = html(createElement(T80Standard, { doc: doc(IN) }));
    expect(h).toContain("Thank you! Visit again.");
    expect(h).not.toContain("Simplified Tax Invoice");
  });
});

describe("printFormat", () => {
  it("dates in the document's zone, whole days unshifted", () => {
    const f = printFormat({ currency: "SAR", symbol: "﷼", placement: "before", timeZone: "Asia/Riyadh" });
    expect(f.day("2026-12-01")).toBe("01 Dec 2026");
    expect(f.day(new Date("2026-11-30T22:30:00Z"))).toBe("01 Dec 2026"); // 01:30 in Riyadh
    expect(f.q("2.5000")).toBe("2.5");
  });
});
