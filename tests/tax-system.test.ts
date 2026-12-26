import { describe, it, expect } from "vitest";
import { countryByCode } from "../src/lib/countries";
import { defaultTaxLabel, defaultTaxSystem, taxSystemOf, taxWords, vatPresetOf, GENERIC_VAT } from "../src/lib/tax-system";
import { zatcaTlv, validSaudiVat } from "../src/lib/zatca";
import { vatBoxes } from "../src/lib/services/reports/vat";
import { toPrinterBytes, qrLine } from "../src/lib/print/escpos";
import { renderBill } from "../src/lib/services/print";
import { canSee } from "../src/lib/reports/run";
import type { Session } from "../src/lib/auth/session";
import type { ReportDef } from "../src/lib/reports/types";

/** Tax systems (docs/modules/tax-and-invoice-templates.md §Tax systems): defaults, words, the VAT return, ZATCA QR. */
const id = (code: string) => countryByCode(code)!.id;

describe("tax system", () => {
  it("defaults from the country and is overridden by settings", () => {
    expect(defaultTaxSystem(countryByCode("IN")!)).toBe("gst");
    expect(defaultTaxSystem(countryByCode("AE")!)).toBe("vat");
    expect(defaultTaxSystem(countryByCode("SA")!)).toBe("vat");
    expect(taxSystemOf({ countryId: id("IN"), settings: {} })).toBe("gst");
    expect(taxSystemOf({ countryId: id("IN"), settings: { tax: { system: "none" } } })).toBe("none");
    expect(taxSystemOf({ countryId: id("AE"), settings: { tax: { system: "bogus" } } })).toBe("vat");
    expect(taxSystemOf(null)).toBe("gst"); // default country India
  });

  it("words for screens and prints", () => {
    const uae = taxWords({ countryId: id("AE"), settings: {} });
    expect(uae).toMatchObject({ system: "vat", tax: "VAT", number: "TRN", india: false, returnName: "VAT 201", zatca: false });
    const ksa = taxWords({ countryId: id("SA"), settings: {} });
    expect(ksa.zatca).toBe(true);
    expect(ksa.invoiceTitle).toContain("Tax Invoice");
    expect(taxWords({ countryId: id("IN"), settings: {} })).toMatchObject({ number: "GSTIN", india: true });
    expect(taxWords({ countryId: id("IN"), settings: { tax: { system: "none" } }, taxLabel1: "PAN" }).number).toBe("PAN");
    expect(vatPresetOf({ countryId: id("GB") }).reduced).toEqual([5]);
    // a country without a preset still gets VAT's shape
    const us = countryByCode("US");
    if (us) { expect(defaultTaxSystem(us)).toBe("none"); expect(vatPresetOf({ countryId: us.id })).toBe(GENERIC_VAT); }
    expect(defaultTaxLabel(countryByCode("AE")!)).toBe("TRN");
    expect(defaultTaxLabel(countryByCode("IN")!)).toBe("GSTIN");
    expect(defaultTaxLabel(countryByCode("IN")!, "none")).toBe("Tax no.");
  });

  it("hides reports of another tax system", () => {
    const r = { slug: "x", perm: "report.tax", taxSystems: ["vat"] } as unknown as ReportDef;
    const session = (countryCode: string) => ({ business: { countryId: id(countryCode), settings: {}, enabledModules: {} }, permissions: new Set(["report.tax"]), denied: new Set() }) as unknown as Session;
    expect(canSee(session("AE"), r)).toBe(true);
    expect(canSee(session("IN"), r)).toBe(false);
  });
});

describe("ZATCA Phase 1 QR", () => {
  it("matches ZATCA's published sample", () => {
    expect(zatcaTlv({ seller: "Bobs Records", vatNumber: "310122393500003", time: new Date("2022-04-25T15:30:00Z"), total: "1000", vat: 150 }))
      .toBe("AQxCb2JzIFJlY29yZHMCDzMxMDEyMjM5MzUwMDAwMwMUMjAyMi0wNC0yNVQxNTozMDowMFoEBzEwMDAuMDAFBjE1MC4wMA==");
  });
  it("counts UTF-8 bytes for Arabic names", () => {
    const b = Buffer.from(zatcaTlv({ seller: "متجر", vatNumber: "300000000000003", time: new Date("2026-01-01T00:00:00Z"), total: 115, vat: 15 }), "base64");
    expect(b[0]).toBe(1);
    expect(b[1]).toBe(8); // four Arabic letters, two bytes each
    expect(b.subarray(2, 10).toString("utf8")).toBe("متجر");
  });
  it("checks a Saudi VAT number", () => {
    expect(validSaudiVat("310122393500003")).toBe(true);
    expect(validSaudiVat("410122393500003")).toBe(false);
    expect(validSaudiVat("31012239350000")).toBe(false);
  });
  it("prints as a native QR on ESC/POS and is left out elsewhere", () => {
    const text = `Shop\n${qrLine("QUJD")}\nThanks`;
    const esc = Buffer.from(toPrinterBytes(text, { profile: "escpos" }));
    // store-data command: GS ( k pL pH 31 50 30 + "QUJD"
    expect(esc.includes(Buffer.from([0x1d, 0x28, 0x6b, 7, 0, 0x31, 0x50, 0x30, ...Buffer.from("QUJD")]))).toBe(true);
    expect(esc.includes(Buffer.from([0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30]))).toBe(true); // print
    expect(esc.toString("latin1")).not.toContain("@@QR");
    const plain = Buffer.from(toPrinterBytes(text, { profile: "text" })).toString("latin1");
    expect(plain).toContain("Shop\nThanks");
    expect(plain).not.toContain("QUJD");
  });
  it("renderBill carries the title, tax number and QR line", () => {
    const out = renderBill({ businessName: "Shop", locationName: "Riyadh", address: "", docNo: "INV-1", tokenNo: null, docDate: new Date("2026-11-12T10:00:00Z"), customerName: null,
      lines: [{ name: "Item", qty: "1", price: "115", total: "115" }], subtotal: "115", discount: "0", tax: "15", grandTotal: "115", payments: [], change: "0", footerText: "Thanks",
      title: "Simplified Tax Invoice", taxNo: "VAT no.: 300000000000003", qr: "QUJD", timeZone: "Asia/Riyadh" });
    expect(out).toContain("Simplified Tax Invoice");
    expect(out).toContain("VAT no.: 300000000000003");
    expect(out.split("\n")).toContain(qrLine("QUJD"));
    expect(out.indexOf(qrLine("QUJD"))).toBeLessThan(out.indexOf("Thanks"));
  });
});

describe("VAT return boxes", () => {
  const row = (side: "out" | "in", cls: "std" | "zero" | "exempt", rate: string, taxable: string, tax: string) => ({ side, cls, rate, region: null, taxable, tax });
  it("standard per rate, zero-rated, exempt, expenses and the net", () => {
    const boxes = vatBoxes([
      row("out", "std", "5.0000", "1000", "50"), row("out", "std", "5.0000", "-100", "-5"), row("out", "zero", "0", "300", "0"), row("out", "exempt", "0", "40", "0"),
      row("in", "std", "5.0000", "400", "20"), row("in", "zero", "0", "60", "0"),
    ], { tax: "3", net: "60" });
    const get = (label: string) => boxes.find((b) => b.label.startsWith(label))!;
    expect(get("Standard-rated sales at 5%")).toMatchObject({ net: "900.00", vat: "45.00" });
    expect(get("Zero-rated sales").net).toBe("300.00");
    expect(get("Exempt sales").net).toBe("40.00");
    expect(get("Total sales")).toMatchObject({ net: "1240.00", vat: "45.00" });
    expect(get("Standard-rated purchases at 5%")).toMatchObject({ net: "400.00", vat: "20.00" });
    expect(get("Expenses and assets bought with VAT")).toMatchObject({ net: "60.00", vat: "3.00" });
    expect(get("Total purchases")).toMatchObject({ net: "520.00", vat: "23.00" });
    expect(get("VAT payable").vat).toBe("22.00");
  });
  it("a refund when input is larger, in the preset's own word", () => {
    const boxes = vatBoxes([row("out", "std", "19", "100", "19"), row("in", "std", "19", "500", "95")], { tax: "0", net: "0" }, "MwSt");
    expect(boxes.at(-1)).toMatchObject({ label: "MwSt refundable / carried forward", vat: "-76.00" });
  });
});
