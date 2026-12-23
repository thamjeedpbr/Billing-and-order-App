import { describe, it, expect } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import { emirateOf, vat201Boxes } from "../src/lib/services/reports/vat";
import { pintAeXml, pintAeTotals, profileExecutionId, tinOf, validTrn, type PintAeInvoice } from "../src/lib/uae/pint-ae";
import { taxWords, allowedTaxSystems, VAT_PRESETS } from "../src/lib/tax-system";
import { countryByCode } from "../src/lib/countries";

/** UAE VAT (docs/modules/tax-and-invoice-templates.md §UAE): VAT 201 boxes, emirates, PINT AE, and country gating. */

type Agg = Parameters<typeof vat201Boxes>[0][number];
const row = (o: Partial<Agg>): Agg => ({ side: "out", cls: "std", rate: "5", region: null, taxable: "0", tax: "0", rc_rate: null, goods: null, ...o });

describe("UAE VAT 201", () => {
  it("reads the emirate from a location's State, however it is written", () => {
    expect(emirateOf("Dubai")?.box).toBe("1b");
    expect(emirateOf("DXB")?.box).toBe("1b");
    expect(emirateOf("Emirate of Sharjah")?.box).toBe("1c");
    expect(emirateOf("Ras Al-Khaimah")?.box).toBe("1f");
    expect(emirateOf("umm al quwain")?.box).toBe("1e");
    expect(emirateOf("Al Fujairah")?.box).toBe("1g");
    expect(emirateOf("Kerala")).toBeNull();
    expect(emirateOf("")).toBeNull();
  });

  it("fills boxes 1a–14 with reverse charge", () => {
    const boxes = vat201Boxes([
      row({ region: "Dubai", taxable: "1000", tax: "50" }),
      row({ region: "Abu Dhabi", taxable: "200", tax: "10" }),
      row({ region: "Dubai", taxable: "-100", tax: "-5" }), // a credit note
      row({ cls: "zero", rate: "0", region: "Dubai", taxable: "300" }),
      row({ cls: "exempt", rate: "0", region: "Dubai", taxable: "40" }),
      row({ side: "in", taxable: "400", tax: "20" }),
      row({ side: "in", cls: "rc", rate: "0", taxable: "600", rc_rate: "5", goods: false }), // imported services
      row({ side: "in", cls: "rc", rate: "0", taxable: "2000", rc_rate: "5", goods: true }), // imported goods
    ], { tax: "3", net: "60" });
    const b = (k: string) => boxes.find((x) => x.box === k)!;
    expect(b("1a")).toMatchObject({ net: "200.00", vat: "10.00" });
    expect(b("1b")).toMatchObject({ net: "900.00", vat: "45.00" });
    expect(b("1c")).toMatchObject({ net: "0.00", vat: "0.00" });
    expect(boxes.find((x) => x.box === "1?")).toBeUndefined();
    expect(b("3")).toMatchObject({ net: "600.00", vat: "30.00" });
    expect(b("4").net).toBe("300.00");
    expect(b("5").net).toBe("40.00");
    expect(b("6")).toMatchObject({ net: "2000.00", vat: "100.00" });
    expect(b("8")).toMatchObject({ net: "4040.00", vat: "185.00" });
    expect(b("9")).toMatchObject({ net: "460.00", vat: "23.00" });
    expect(b("10")).toMatchObject({ net: "2600.00", vat: "130.00" });
    expect(b("11")).toMatchObject({ net: "3060.00", vat: "153.00" });
    expect([b("12").vat, b("13").vat, b("14").vat]).toEqual(["185.00", "153.00", "32.00"]);
  });

  it("shows supplies whose shop has no emirate on a line of their own", () => {
    const boxes = vat201Boxes([row({ region: "Main road", taxable: "100", tax: "5" })], { tax: "0", net: "0" });
    expect(boxes.find((x) => x.box === "1?")).toMatchObject({ net: "100.00", vat: "5.00" });
    expect(boxes.find((x) => x.box === "8")!.vat).toBe("5.00");
  });
});

describe("PINT AE", () => {
  const inv = (o: Partial<PintAeInvoice> = {}): PintAeInvoice => ({
    type: "invoice", id: "INV-0007", uuid: "0b0c5a3e-8f1d-5c11-9a55-0242ac120002", issueDate: "2026-11-24", currency: "AED",
    seller: { name: "Dubai Mobiles LLC", trn: "100123456700003", city: "Dubai", emirate: "Dubai" },
    buyer: { name: "Sharjah Traders & Co", trn: "100765432100003", emirate: "Sharjah" },
    lines: [{ name: "Phone <128GB>", quantity: 2, unitCode: "C62", price: "1000", cat: "S", rate: 5 }, { name: "Export service", quantity: 1, unitCode: "C62", price: "250", cat: "Z", rate: 0 }],
    ...o,
  });

  it("TRN, TIN and the 8 flags", () => {
    expect(validTrn("100123456700003")).toBe(true);
    expect(validTrn("310122393500003")).toBe(false);
    expect(tinOf("100123456700003")).toBe("1001234567");
    expect(profileExecutionId()).toBe("00000000");
    expect(profileExecutionId({ freeZone: true, exports: true })).toBe("10000001");
  });

  it("builds a UBL invoice with the UAE identifiers and totals", () => {
    const xml = pintAeXml(inv());
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    const one = (tag: string) => doc.getElementsByTagName(tag)[0]?.textContent;
    expect(doc.documentElement!.localName).toBe("Invoice");
    expect(one("cbc:InvoiceTypeCode")).toBe("380");
    expect(one("cbc:ProfileExecutionID")).toBe("00000000");
    expect(doc.getElementsByTagName("cbc:EndpointID")[0]!.getAttribute("schemeID")).toBe("0235");
    expect(one("cbc:EndpointID")).toBe("1001234567");
    expect(one("cbc:TaxInclusiveAmount")).toBe("2350.00");
    expect(doc.getElementsByTagName("cac:TaxTotal")[0]!.getElementsByTagName("cbc:TaxAmount")[0]!.textContent).toBe("100.00");
    expect(doc.getElementsByTagName("cac:TaxSubtotal")).toHaveLength(2);
    expect(xml).toContain("Sharjah Traders &amp; Co");
    expect(xml).toContain("Phone &lt;128GB&gt;");
    expect(xml).not.toContain("aedtotal-incl-vat");
  });

  it("a credit note in USD carries its AED total, and reverse charge has no VAT", () => {
    const xml = pintAeXml(inv({ type: "credit", currency: "USD", aedRate: "3.6725", billingRef: { id: "INV-0001", issueDate: "2026-11-01" },
      lines: [{ name: "Licence", quantity: 1, unitCode: "C62", price: "100", cat: "S", rate: 5 }, { name: "Scrap gold", quantity: 1, unitCode: "C62", price: "50", cat: "AE", rate: 5 }] }));
    expect(xml).toContain("<CreditNote ");
    expect(xml).toContain("<cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode>");
    expect(xml).toContain("<cbc:TaxCurrencyCode>AED</cbc:TaxCurrencyCode>");
    expect(xml).toContain("<cbc:ID>AED</cbc:ID><cbc:DocumentTypeCode>aedtotal-incl-vat</cbc:DocumentTypeCode><cbc:DocumentDescription>569.24</cbc:DocumentDescription>"); // 155 × 3.6725
    expect(xml).toContain('<cbc:TaxAmount currencyID="AED">18.36</cbc:TaxAmount>');
    expect(xml).toContain("<cbc:ID>INV-0001</cbc:ID><cbc:IssueDate>2026-11-01</cbc:IssueDate>");
    const t = pintAeTotals(inv({ lines: [{ name: "x", quantity: 1, unitCode: "C62", price: "50", cat: "AE", rate: 5 }] }));
    expect(t.tax.toFixed(2)).toBe("0.00");
  });
});

describe("country add-ons", () => {
  it("GST only in India, ZATCA only in Saudi Arabia, VAT 201 / PINT AE only in the UAE", () => {
    const IN = countryByCode("IN")!, SA = countryByCode("SA")!, AE = countryByCode("AE")!;
    expect(allowedTaxSystems(IN)).toEqual(["gst", "none"]);
    expect(allowedTaxSystems(SA)).toEqual(["vat", "none"]);
    expect(allowedTaxSystems(AE)).toEqual(["vat", "none"]);
    // a stored "gst" outside India falls back to the country's system
    const sa = taxWords({ countryId: SA.id, settings: { tax: { system: "gst" } } });
    expect([sa.system, sa.zatca, sa.uae]).toEqual(["vat", true, false]);
    const ae = taxWords({ countryId: AE.id, settings: {} });
    expect([ae.system, ae.zatca, ae.uae, ae.country]).toEqual(["vat", false, true, "AE"]);
    const ind = taxWords({ countryId: IN.id, settings: {} });
    expect([ind.system, ind.zatca, ind.uae]).toEqual(["gst", false, false]);
    expect(VAT_PRESETS.AE!.reverseCharge).toBe(true);
    expect(VAT_PRESETS.SA!.reverseCharge).toBeUndefined();
  });
});
