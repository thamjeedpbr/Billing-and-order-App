import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SalePrintDoc } from "@/lib/print/doc";
import type { TaxWords } from "@/lib/tax-system";
import { printFormat } from "@/lib/print/format";
import { resolveSettings } from "@/lib/print/settings";
import { TEMPLATES, TEMPLATE_KEYS, countryPack, type TemplateDef, type TemplateKey } from "@/components/print/templates";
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
    title: tax.invoiceTitle, number: "INV-1", date: "2026-12-01T05:12:00Z", refs: [], partyRole: "Bill to", saudiKind: sa ? "standard" : null,
    customer: { name: "Acme", taxLabel: tax.number, taxNumber: "CUST-TAX-1" }, branch: "Main", preparedBy: "Asha", paymentStatus: "Paid",
    lines: [{ id: 1, name: "Phone", qty: "1", rateExc: "100000.00", discExc: "0.00", taxable: "100000.00", taxRate: 15, tax: "15000.00", amount: "115000.00", rateInc: "115000.00", margin: false }],
    totals: { itemCount: 1, qty: "1", subtotal: "115000.00", discount: "0.00", discountLabel: "Discount", lineTaxable: "100000.00", lineTax: "15000.00", lineDisc: "0.00", lineAmount: "115000.00", afterDiscount: false, taxableCharged: "100000.00", taxCharged: "15000.00", marginTotal: "0.00", shipping: "0.00", otherCharges: [], roundOff: "0.00", grand: "115000.00", paid: "115000.00", due: "0.00" },
    taxSummary: [{ component: tax.tax, rate: 15, amount: "15000.00" }], hsnSummary: [], payments: [{ date: "2026-12-01T05:12:00Z", method: "Cash", amount: "115000.00" }],
    words: sa ? "One Hundred Fifteen Thousand Saudi Riyals Only" : "Rupees One Lakh Fifteen Thousand Only",
    wordsAr: sa ? "فقط مائة وخمسة عشر ألف ريال سعودي لا غير" : null,
    qr: sa ? { kind: "zatca", svg: "<svg data-qr></svg>" } : null,
    flags: { showHsn: false, showDisc: false, showTax: true },
    ...over,
  };
}
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const settingsOf = (k: TemplateKey) => resolveSettings(TEMPLATES[k].defaults, null, TEMPLATES[k].locks);
const std = settingsOf("a4.standard");

describe("a4.standard", () => {
  it("India: GSTIN, GST column, lakh grouping, rupee words", () => {
    const h = html(createElement(A4Standard, { doc: doc(IN), s: std }));
    expect(h).toContain("GSTIN: CUST-TAX-1");
    expect(h).toMatch(/>GST<\/th>/);
    expect(h).toContain("₹1,15,000.00");
    expect(h).toContain("Rupees One Lakh");
  });
  it("Saudi Arabia: VAT labels, international grouping, Arabic words and the QR — nothing Indian", () => {
    const h = html(createElement(A4Standard, { doc: doc(SA), s: std }));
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
    const h = html(createElement(T80Standard, { doc: doc(SA, { kind: "pos_bill", customer: null, saudiKind: "simplified" }), s: settingsOf("t80.standard") }));
    expect(h).toContain("Simplified Tax Invoice");
    expect(h).toContain("data-qr");
    expect(h).toContain("01 Dec 2026, 08:12 am");
  });
  it("the shop's footer, else the stock line", () => {
    expect(html(createElement(T80Standard, { doc: doc(IN, { footer: "Come back soon" }), s: settingsOf("t80.standard") }))).toContain("Come back soon");
    const h = html(createElement(T80Standard, { doc: doc(IN), s: settingsOf("t80.standard") }));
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

const AE: TaxWords = { system: "vat", country: "AE", uae: true, tax: "VAT", number: "TRN", india: false, invoiceTitle: "Tax Invoice", returnName: "VAT 201", zatca: false };
const aeDoc = (over: Partial<SalePrintDoc> = {}) => doc(AE, { locale: { currency: "AED", symbol: "AED", placement: "before", timeZone: "Asia/Dubai" }, wordsAr: null, qr: null, ...over });

describe("every built-in renders every kind it supports (docs/33 P1)", () => {
  for (const [key, def] of Object.entries(TEMPLATES) as Array<[TemplateKey, (typeof TEMPLATES)[TemplateKey]]>) {
    it(key, () => {
      for (const kind of def.kinds) for (const d of [doc(IN, { kind }), doc(SA, { kind }), aeDoc({ kind })]) {
        const h = html(createElement(def.Component, { doc: d, s: settingsOf(key) }));
        expect(h).toContain("INV-1");
      }
    });
  }
});

describe("country templates", () => {
  it("a4.saudi: bilingual boxes, seller and buyer VAT no., QR, Arabic words", () => {
    const h = html(createElement(TEMPLATES["a4.saudi"].Component, { doc: doc(SA), s: settingsOf("a4.saudi") }));
    for (const t of ["فاتورة ضريبية", "البائع", "المشتري", "300000000000003", "CUST-TAX-1", "data-qr", "فقط مائة", "Total incl. VAT"]) expect(h).toContain(t);
  });
  it("a4.saudi: a buyer without a VAT no. gets a simplified tax invoice", () => {
    const h = html(createElement(TEMPLATES["a4.saudi"].Component, { doc: doc(SA, { saudiKind: "simplified" }), s: settingsOf("a4.saudi") }));
    expect(h).toContain("Simplified Tax Invoice");
    expect(h).toContain("فاتورة ضريبية مبسطة");
  });
  it("a4.saudi: header with the VAT no., no Arabic name printed twice, walk-in buyer without empty rows", () => {
    const h = html(createElement(TEMPLATES["a4.saudi"].Component, { doc: doc(SA, { saudiKind: "simplified", customer: null }), s: settingsOf("a4.saudi") }));
    // the header once (no Arabic name set, so not repeated on the right) and the seller box
    expect(h.split(">Shop<").length - 1).toBe(2);
    expect(h).toContain("Walk-in customer");
    expect(h).not.toContain("الهاتف");
    expect(h).toContain("ZATCA e-invoice QR");
    // VAT and its rate in one column
    expect(h).toContain("15,000.00 (15%)");
    expect(h).not.toContain("VAT %");
  });
  it("a4.saudi: the QR can't be switched off (ZATCA lock)", () => {
    const s = resolveSettings(TEMPLATES["a4.saudi"].defaults, { qr: { kind: "none" } }, TEMPLATES["a4.saudi"].locks);
    expect(s.qr.kind).toBe("auto");
    expect(html(createElement(TEMPLATES["a4.saudi"].Component, { doc: doc(SA), s }))).toContain("data-qr");
  });
  it("a4.saudi-grid: ruled e-invoice — bilingual labels, VAT per line, payments and totals, the bank · QR · address box, ZATCA's UUID", () => {
    const K = "a4.saudi-grid" as const;
    const d = doc(SA, { zatcaUuid: "a37539e7-3340-4244-a7ae-d288539eb49e", seller: { ...doc(SA).seller, address: "King Fahad Rd, Riyadh" } });
    const h = html(createElement(TEMPLATES[K].Component, { doc: d, s: resolveSettings(TEMPLATES[K].defaults, { footer: { bank: "SNB IBAN SA45" } }, TEMPLATES[K].locks) }));
    for (const t of ["Tax Invoice", "فاتورة ضريبية", "Seller", "المشتري", "CUST-TAX-1", "Unit price (excl. VAT)", "VAT amount", "15%", "Payment details", "Totals in SAR", "Subtotal (excl. VAT)", "Total taxable amount", "Total (incl. VAT)", "a37539e7-3340", "Bank account details", "SNB IBAN SA45", "data-qr", "no signature required"]) expect(h).toContain(t);
    // not signed for ZATCA yet: no UUID row, and not called an electronic invoice; no bank details, the QR alone
    const plain = html(createElement(TEMPLATES[K].Component, { doc: doc(SA), s: settingsOf(K) }));
    expect(plain).toContain("data-qr");
    for (const t of ["UUID", "no signature required", "Bank account details"]) expect(plain).not.toContain(t);
  });
  it("a4.saudi-grid-ar: the same in Arabic alone, right to left; the QR and the language are locked", () => {
    const K = "a4.saudi-grid-ar" as const;
    const s = resolveSettings(TEMPLATES[K].defaults, { qr: { kind: "none" }, style: { language: "en" } }, TEMPLATES[K].locks);
    const h = html(createElement(TEMPLATES[K].Component, { doc: doc(SA, { lines: [{ ...doc(SA).lines[0]!, nameAr: "هاتف" }] }), s }));
    for (const t of ['dir="rtl"', "فاتورة ضريبية", "البائع", "هاتف", "تفاصيل الدفع", "فقط مائة", "data-qr"]) expect(h).toContain(t);
    for (const t of ["Tax Invoice", "Seller", "Payment details", "Unit price", "Saudi Riyals", ">Phone<"]) expect(h).not.toContain(t);
  });
  it("a4.uae: supplier and customer TRN, VAT total in AED", () => {
    const h = html(createElement(TEMPLATES["a4.uae"].Component, { doc: aeDoc(), s: settingsOf("a4.uae") }));
    expect(h).toContain("Supplier TRN");
    expect(h).toContain("Customer TRN");
    expect(h).toContain("VAT total (AED)");
    expect(h).not.toContain("GSTIN");
  });
  it("a4.india: place of supply, CGST + SGST columns, HSN summary; IGST across states", () => {
    const line = { ...doc(IN).lines[0]!, hsn: "8517", taxRate: 18, cgst: "7500.00", sgst: "7500.00", igst: "0.00" };
    const base = { lines: [line], placeOfSupply: "32-Kerala", hsnSummary: [{ hsn: "8517", rate: 18, taxable: "100000.00", tax: "15000.00", cgst: "7500.00", sgst: "7500.00", igst: "0.00" }], flags: { showHsn: true, showDisc: false, showTax: true } };
    const intra = html(createElement(TEMPLATES["a4.india"].Component, { doc: doc(IN, { ...base, interState: false, totals: { ...doc(IN).totals, gst: { cgst: "7500.00", sgst: "7500.00", igst: "0.00" } } }), s: settingsOf("a4.india") }));
    for (const t of ["32-Kerala", ">CGST<", ">SGST<", "HSN/SAC summary", "8517", "Intra-state"]) expect(intra).toContain(t);
    const inter = html(createElement(TEMPLATES["a4.india"].Component, { doc: doc(IN, { ...base, interState: true }), s: settingsOf("a4.india") }));
    expect(inter).toContain(">IGST<");
    expect(inter).not.toContain(">CGST<");
  });
  it("a4.india: no GST charged prints a bill of supply", () => {
    const h = html(createElement(TEMPLATES["a4.india"].Component, { doc: doc(IN, { flags: { showHsn: false, showDisc: false, showTax: false } }), s: settingsOf("a4.india") }));
    expect(h).toContain("Bill of Supply");
  });
  it("a discount on one item prints under it on every receipt, unless the shop hides the Discount column", () => {
    const line = { ...doc(IN).lines[0]!, qty: "2", rateInc: "90.00", amount: "180.00", discLabel: "10%", discInc: { price: "100.00", off: "20.00", label: "10%" } };
    for (const k of ["t80.standard", "t80.india", "t80.market-india"] as const) {
      const d = doc(IN, { kind: "pos_bill", lines: [line] });
      expect(html(createElement(TEMPLATES[k].Component, { doc: d, s: settingsOf(k) })), k).toContain("Price 100.00 · Discount 10% −20.00");
      expect(html(createElement(TEMPLATES[k].Component, { doc: d, s: resolveSettings(TEMPLATES[k].defaults, { columns: { discount: false } }, TEMPLATES[k].locks) })), k).not.toContain("−20.00");
      expect(html(createElement(TEMPLATES[k].Component, { doc: doc(IN, { kind: "pos_bill" }), s: settingsOf(k) })), k).not.toContain("Price 1");
    }
    expect(html(createElement(TEMPLATES["t80.saudi"].Component, { doc: doc(SA, { kind: "pos_bill", lines: [line] }), s: settingsOf("t80.saudi") }))).toContain("الخصم");
  });
  it("t80.market: numbered lines, MRP (or the shop's own price name), GST / VAT table by rate, payments side by side", () => {
    const lines = [
      { id: 1, name: "Onion", sku: "585124", hsn: "07031010", qty: "1.18", unit: "kgs", rateExc: "46.00", discExc: "0.00", taxable: "54.05", taxRate: 0, tax: "0.00", amount: "54.05", rateInc: "46.00", margin: false },
      { id: 2, name: "Detergent 4kg", sku: "715361", hsn: "34025000", qty: "1", unit: "pcs", rateExc: "296.61", discExc: "0.00", taxable: "296.61", taxRate: 18, tax: "53.39", amount: "350.00", rateInc: "350.00", margin: false },
    ];
    const rateSummary = [{ rate: 0, taxable: "54.05", tax: "0.00", cgst: "0.00", sgst: "0.00", igst: "0.00" }, { rate: 18, taxable: "296.61", tax: "53.39", cgst: "26.70", sgst: "26.69", igst: "0.00" }];
    const d = doc(IN, { kind: "pos_bill", lines, rateSummary, payments: [{ date: "2026-12-01T05:12:00Z", method: "Card", amount: "404.05" }] });
    const ind = html(createElement(TEMPLATES["t80.market-india"].Component, { doc: d, s: settingsOf("t80.market-india") }));
    for (const t of ["TAX INVOICE", "Inv No", "Onion", "585124", "KGS", "× 46.00", "HSN: 07031010", "Qty × MRP", "GST%", "CGST", "SGST", "26.70", "Invoice Total", "Rupees One Lakh", "Card", "Served by", "Total Items"]) expect(ind).toContain(t);
    expect(ind).not.toContain("الرقم الضريبي");
    // the shop renames the price: JRP
    const jrp = html(createElement(TEMPLATES["t80.market-india"].Component, { doc: d, s: resolveSettings(TEMPLATES["t80.market-india"].defaults, { labels: { rate: "JRP" } }, TEMPLATES["t80.market-india"].locks) }));
    expect(jrp).toContain("Qty × JRP");
    expect(jrp).not.toContain("MRP");
    const sa = html(createElement(TEMPLATES["t80.market-saudi"].Component, { doc: doc(SA, { kind: "pos_bill", saudiKind: "simplified", rateSummary: [{ rate: 15, taxable: "100000.00", tax: "15000.00" }] }), s: settingsOf("t80.market-saudi") }));
    for (const t of ["SIMPLIFIED TAX INVOICE", "فاتورة ضريبية مبسطة", "VAT%", "Total VAT", "data-qr", "الإجمالي شامل الضريبة"]) expect(sa).toContain(t);
    expect(sa).not.toContain("CGST");
    // the Saudi layout picked by an Indian shop: English only, number and date on their own rows
    const inSa = html(createElement(TEMPLATES["t80.market-saudi"].Component, { doc: d, s: settingsOf("t80.market-saudi") }));
    for (const t of ["TAX INVOICE", "Inv No", "Date", "GST%"]) expect(inSa).toContain(t);
    for (const t of ["فاتورة", "رقم الفاتورة", "الصنف"]) expect(inSa).not.toContain(t);
  });

  it("t80.saudi: boxed bilingual with the QR; t80.india: GSTIN and CGST / SGST", () => {
    const sa = html(createElement(TEMPLATES["t80.saudi"].Component, { doc: doc(SA, { kind: "pos_bill", saudiKind: "simplified" }), s: settingsOf("t80.saudi") }));
    for (const t of ["Simplified Tax Invoice", "فاتورة ضريبية مبسطة", "الرقم الضريبي", "data-qr", "Total excl. VAT", "VAT 15%", "Total incl. VAT", "Cashier", "Asha", "Thank you for your visit"]) expect(sa).toContain(t);
    // no phone on the bill: no phone row; "Items total" equals the grand total, so it is left off
    expect(sa).not.toContain("الجوال");
    expect(sa).not.toContain("Items total");
    const withPhone = html(createElement(TEMPLATES["t80.saudi"].Component, { doc: doc(SA, { kind: "pos_bill", saudiKind: "simplified", customer: { name: "Acme", phone: "+966 50 000 0000" } }), s: settingsOf("t80.saudi") }));
    for (const t of ["الجوال", "+966 50 000 0000"]) expect(withPhone).toContain(t);
    // t80.saudi keeps its heading band under the header
    expect(sa).toContain('class="band"');
    const ind = html(createElement(TEMPLATES["t80.india"].Component, { doc: doc(IN, { kind: "pos_bill", totals: { ...doc(IN).totals, gst: { cgst: "7500.00", sgst: "7500.00", igst: "0.00" } } }), s: settingsOf("t80.india") }));
    for (const t of ["GSTIN: 29ABCDE1234F1Z5", "CGST", "SGST", "Tax Invoice"]) expect(ind).toContain(t);
  });
  it("t80.saudi-top: the heading on one line at the top, then the name, then VAT NO - … - الرقم الضريبي", () => {
    const own = settingsOf("t80.saudi-top");
    const sa = html(createElement(TEMPLATES["t80.saudi-top"].Component, { doc: doc(SA, { kind: "pos_bill", saudiKind: "simplified" }), s: own }));
    const at = (t: string) => sa.indexOf(t);
    expect(at("Simplified Tax Invoice")).toBeGreaterThan(-1);
    expect(sa).toContain('Simplified Tax Invoice - <span class="ar">فاتورة ضريبية مبسطة</span>');
    expect(at("Simplified Tax Invoice")).toBeLessThan(at(">Shop<"));
    expect(at(">Shop<")).toBeLessThan(at("VAT NO - "));
    expect(sa).toContain('300000000000003</b> - <span class="ar">الرقم الضريبي</span>');
    expect(sa).not.toContain('class="band"');
    // under the company's own HTML header the heading band and the VAT row stay (ZATCA)
    const withHtml = html(createElement(TEMPLATES["t80.saudi-top"].Component, { doc: doc(SA, { kind: "pos_bill", saudiKind: "simplified" }), s: { ...own, header: { ...own.header, mode: "html", html: "<div>My shop</div>" } } }));
    for (const t of ['class="band"', "Simplified Tax Invoice", "الرقم الضريبي", "300000000000003"]) expect(withHtml).toContain(t);
  });
  it("every Saudi template titles a cash sale Simplified Tax Invoice and a B2B one Tax Invoice (ZATCA)", () => {
    const sa = TEMPLATE_KEYS.filter((k) => (TEMPLATES[k] as TemplateDef).country === "SA");
    expect(sa.length).toBeGreaterThan(4);
    for (const k of sa) {
      const kind = TEMPLATES[k].paper === "thermal" ? "pos_bill" as const : "sale_invoice" as const;
      const b2c = html(createElement(TEMPLATES[k].Component, { doc: doc(SA, { kind, saudiKind: "simplified" }), s: settingsOf(k) }));
      expect(b2c, k).toContain("فاتورة ضريبية مبسطة");
      const b2b = html(createElement(TEMPLATES[k].Component, { doc: doc(SA, { kind, saudiKind: "standard" }), s: settingsOf(k) }));
      expect(b2b, k).toContain("فاتورة ضريبية");
      expect(b2b, k).not.toContain("مبسطة");
    }
  });
  it("a cancelled bill: CANCELLED on the receipt (top and bottom, Arabic on the Saudi one) and the A4 stamp", () => {
    const c = { kind: "pos_bill" as const, saudiKind: "simplified" as const, status: "cancelled" as const, qr: null, payments: [] };
    const sa = html(createElement(TEMPLATES["t80.saudi"].Component, { doc: doc(SA, c), s: settingsOf("t80.saudi") }));
    expect(sa.split("*** CANCELLED ***").length - 1).toBe(2);
    expect(sa).toContain("ملغاة");
    const std = html(createElement(T80Standard, { doc: doc(IN, { status: "cancelled" }), s: resolveSettings({}, null) }));
    expect(std).toContain("*** CANCELLED ***");
    expect(std).not.toContain("ملغاة");
    const a4 = html(createElement(TEMPLATES["a4.saudi"].Component, { doc: doc(SA, { status: "cancelled", qr: null }), s: settingsOf("a4.saudi") }));
    expect(a4).toContain("CANCELLED");
    expect(a4).toContain("ملغاة");
    expect(html(createElement(T80Standard, { doc: doc(IN), s: resolveSettings({}, null) }))).not.toContain("CANCELLED");
  });
  it("t80.standard on 58 mm", () => {
    const s = resolveSettings({}, { style: { width: 58 } });
    expect(html(createElement(T80Standard, { doc: doc(IN), s }))).toContain("52mm");
  });
  it("company overrides: heading, labels, footer text, letterhead", () => {
    const s = resolveSettings({}, { headings: { sale_invoice: { en: "Our Bill" } }, labels: { customer: "Sold to" }, footer: { text: "Goods once sold are not taken back", terms: "Pay in 15 days" }, header: { mode: "letterhead", letterheadUrl: "https://x.test/lh.png" } });
    const h = html(createElement(A4Standard, { doc: doc(IN), s }));
    for (const t of ["Our Bill", "Sold to", "Goods once sold", "Pay in 15 days", "lh.png"]) expect(h).toContain(t);
  });
});

describe("country packs (docs/33 §4.4)", () => {
  it("picks each country's templates", () => {
    expect(countryPack("SA", "sale_invoice", "a4")).toBe("a4.saudi");
    expect(countryPack("SA", "pos_bill", "thermal")).toBe("t80.saudi");
    expect(countryPack("AE", "sale_invoice", "a4")).toBe("a4.uae");
    expect(countryPack("IN", "sale_invoice", "a4")).toBe("a4.india");
    expect(countryPack("IN", "pos_bill", "thermal")).toBe("t80.india");
    expect(countryPack("GB", "sale_invoice", "a4")).toBe("a4.standard");
    expect(countryPack("SA", "quotation", "a4")).toBe("a4.minimal");
  });
});

// ---- docs/33 P3–P5: other documents, the shell, text-mode receipts, raster lines
import { renderPrintDocText, toAscii } from "@/lib/print/text";
import { imageLine, toPrinterBytes } from "@/lib/print/escpos";
import { packBits } from "@/lib/print/bitmap";
import { numberLabelOf } from "@/components/print/blocks/common";
import { PrintShell } from "@/components/print/templates/shell";
import { sampleDoc } from "@/lib/print/sample";

describe("other documents (P3)", () => {
  it("a delivery note prints quantities, no prices, and a receiver line", () => {
    const h = html(createElement(TEMPLATES["a4.minimal"].Component, { doc: doc(IN, { kind: "delivery_note", flags: { showHsn: false, showDisc: false, showTax: true, noPrices: true } }), s: settingsOf("a4.minimal") }));
    expect(h).toContain("Delivery Note");
    expect(h).toContain("Delivery note no.");
    expect(h).toContain("Received in good condition");
    expect(h).not.toContain("1,15,000.00");
  });
  it("a credit note, quotation and GRN carry their own heading and number label", () => {
    expect(html(createElement(A4Standard, { doc: doc(IN, { kind: "credit_note", refs: [{ label: "Original invoice", value: "INV-9" }] }), s: std }))).toContain("Original invoice");
    expect(html(createElement(A4Standard, { doc: doc(IN, { kind: "quotation" }), s: std }))).toContain("Quotation no.");
    expect(numberLabelOf("goods_received")).toBe("GRN no.");
    expect(numberLabelOf("purchase_return")).toBe("Return no.");
  });
  it("a Saudi credit note to a VAT-registered buyer is a Credit Note, otherwise a Simplified one", () => {
    const s = settingsOf("a4.saudi");
    expect(html(createElement(TEMPLATES["a4.saudi"].Component, { doc: doc(SA, { kind: "credit_note" }), s }))).toContain("Credit Note");
    expect(html(createElement(TEMPLATES["a4.saudi"].Component, { doc: doc(SA, { kind: "credit_note", saudiKind: "simplified" }), s }))).toContain("Simplified Credit Note");
  });
});

describe("PrintShell (P4)", () => {
  const head = { kind: "repair_job_card" as const, tax: SA, saudiKind: null, locale: doc(SA).locale, seller: doc(SA).seller, flags: { showHsn: false, showDisc: false, showTax: false } };
  it("A4: the company's seller block, the bilingual heading for Saudi Arabia, meta and footer", () => {
    const s = { ...std, footer: { ...std.footer, text: "Visit again" } };
    // PrintShell types `children` as a required prop, so it goes in the props object (as JSX would put it)
    // eslint-disable-next-line react/no-children-prop
    const h = html(createElement(PrintShell, { head, s, paper: "a4", meta: [["Job no.", "J-1"]], children: createElement("p", null, "body") }));
    expect(h).toContain("Job Card");
    expect(h).toContain("بطاقة عمل");
    expect(h).toContain("J-1");
    expect(h).toContain("Visit again");
    expect(h).toContain("300000000000003");
  });
  it("thermal, with a title override and no Arabic when told so", () => {
    // eslint-disable-next-line react/no-children-prop
    const h = html(createElement(PrintShell, { head: { ...head, tax: IN }, s: settingsOf("t80.standard"), paper: "thermal", title: { en: "Day report", ar: null }, children: "x" }));
    expect(h).toContain("Day report");
    expect(h).not.toContain("·");
  });
});

describe("loyalty points line", () => {
  const loyalty = { used: "400", earned: "18", balance: "1618" };
  const sale = (Object.keys(TEMPLATES) as Array<keyof typeof TEMPLATES>).filter((k) => ["sale_invoice", "pos_bill"].some((x) => (TEMPLATES[k].kinds as readonly string[]).includes(x)));
  it("every bill template prints what was used, what was earned and the balance, once", () => {
    expect(sale.length).toBeGreaterThan(5);
    for (const k of sale) {
      const show = (d: SalePrintDoc) => html(createElement(TEMPLATES[k].Component, { doc: d, s: settingsOf(k) }));
      const h = show(doc(IN, { loyalty })).replace(/<!-- -->/g, "");
      expect(h.split("used <b>400</b> points, earned <b>18</b> · balance <b>1,618</b>").length - 1, k).toBe(1);
      expect(show(doc(IN)), k).not.toContain("· balance <b>");
    }
  });
  it("the plain-text receipt too", () => {
    expect(renderPrintDocText(doc(IN, { loyalty }), settingsOf("t80.india"), 48)).toContain("You used 400 points, earned 18 - balance 1,618");
  });
});

describe("category under the item on receipts", () => {
  const d = doc(SA, { kind: "pos_bill", lines: [{ ...doc(SA).lines[0]!, category: "Mobiles" }] });
  const keys = TEMPLATE_KEYS.filter((k) => TEMPLATES[k].paper === "thermal");
  it("prints on every thermal template, and can be switched off", () => {
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      const show = (o: Parameters<typeof resolveSettings>[1]) => html(createElement(TEMPLATES[k].Component, { doc: d, s: resolveSettings(TEMPLATES[k].defaults, o, TEMPLATES[k].locks) }));
      expect(show(null), k).toMatch(/Phone.*<div[^>]*>Mobiles<\/div>/);
      expect(show({ columns: { category: false } }), k).not.toContain("Mobiles");
    }
  });
  it("the plain-text receipt too", () => {
    expect(renderPrintDocText(d, settingsOf("t80.standard"), 48)).toContain("  Mobiles");
  });
});

describe("text-mode receipt on PrintDoc (P5)", () => {
  it("India: GSTIN, CGST + SGST, the template's footer, 48 columns", () => {
    const d = doc(IN, { totals: { ...doc(IN).totals, gst: { cgst: "7500.00", sgst: "7500.00", igst: "0.00" } }, footer: "Thanks from Shop" });
    const t = renderPrintDocText(d, settingsOf("t80.india"), 48);
    expect(t).toContain("GSTIN: 29ABCDE1234F1Z5");
    expect(t).toContain("CGST (incl.)");
    expect(t).toContain("Thanks from Shop");
    expect(t).toContain("TAX INVOICE");
    for (const l of t.split("\n")) expect(l.length).toBeLessThanOrEqual(48);
    expect(/[^\x20-\x7e\n]/.test(t)).toBe(false);
  });
  it("Saudi Arabia: the ZATCA heading and a printer-drawn QR line; 58 mm keeps to 32 columns", () => {
    const d = doc(SA, { saudiKind: "simplified", qr: { kind: "zatca", svg: "<svg/>", text: "AQRTaG9w" } });
    const t = renderPrintDocText(d, settingsOf("t80.saudi"), 32);
    expect(t).toContain("SIMPLIFIED TAX INVOICE");
    expect(t).toContain("@@QR:AQRTaG9w");
    for (const l of t.split("\n").filter((x) => !x.startsWith("@@"))) expect(l.length).toBeLessThanOrEqual(32);
  });
  it("a company heading and labels win; QR off leaves it out", () => {
    const s = resolveSettings({}, { headings: { pos_bill: { en: "Cash Memo" } }, labels: { grand: "Net" }, qr: { kind: "none" } }, []);
    const t = renderPrintDocText(doc(SA, { kind: "pos_bill", qr: { kind: "zatca", svg: "", text: "X" } }), s, 48);
    expect(t).toContain("CASH MEMO");
    expect(t).toContain("NET");
    expect(t).not.toContain("@@QR:");
  });
  it("toAscii spells currency signs as the code and drops other scripts", () => {
    expect(toAscii("₹ 1,200 · paid", "INR")).toBe("INR 1,200 - paid");
    expect(toAscii("فاتورة Bill")).toBe("Bill");
    expect(toAscii("\u20c1 1,200", "SAR")).toBe("SAR 1,200");
    expect(toAscii("﷼ 50", "SAR")).toBe("SAR 50");
  });
  it("a sample document renders on every thermal template", () => {
    for (const k of ["t80.standard", "t80.saudi", "t80.india"] as const) {
      const t = renderPrintDocText(sampleDoc(k === "t80.india" ? IN : SA, doc(SA).locale, { name: "Shop" }, "pos_bill"), settingsOf(k), 48);
      expect(t.split("\n").length).toBeGreaterThan(10);
    }
  });
});

describe("ESC/POS raster lines (P5)", () => {
  it("an image line prints as GS v 0 with the bitmap's size", () => {
    const bmp = packBits([1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1], 9, 2);
    const bytes = Array.from(toPrinterBytes(`Hi\n${imageLine(bmp)}\nBye`, { profile: "escpos", cut: false }));
    const at = bytes.findIndex((b, i) => b === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30);
    expect(at).toBeGreaterThan(0);
    expect(bytes.slice(at + 4, at + 8)).toEqual([2, 0, 2, 0]);
    expect(bytes.slice(at + 8, at + 12)).toEqual(Array.from(bmp.data));
  });
  it("Star and text printers, and bad data, leave the picture out", () => {
    const line = imageLine(packBits([1], 1, 1));
    expect(Array.from(toPrinterBytes(line, { profile: "text" })).includes(0x76)).toBe(false);
    expect(Array.from(toPrinterBytes("@@IMG:8:1:!!", { profile: "escpos" })).includes(0x76)).toBe(false);
  });
});
