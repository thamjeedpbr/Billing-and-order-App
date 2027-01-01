import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import { fitBill, taxableFor } from "@/lib/zatca/fit";
import { invoiceXml, totals, FIRST_PIH, type ZatcaInvoice } from "@/lib/zatca/ubl";
import { qrOfXml, qrTotals, signInvoice, xmlTotals } from "@/lib/zatca/sign";
import { newPrivateKey } from "@/lib/zatca/csr";
import { testCertificate } from "./zatca-fixtures";
import { zatcaPrintable } from "@/lib/services/zatca";

const seller = { name: "Test Mobiles Co", vatNumber: "399999999900003", crn: "1010010000", address: { street: "King Fahd Road", building: "1234", district: "Al Olaya", city: "Riyadh", postalZone: "12345" } };
const base = (lines: ZatcaInvoice["lines"], extra: Partial<ZatcaInvoice> = {}): ZatcaInvoice => ({
  kind: "simplified", type: "invoice", id: "INV-1", uuid: "8e6000cf-1a98-4174-b3e7-b5d5954bc10d", issueDate: "2026-12-04", issueTime: "10:00:00",
  currency: "SAR", icv: 1, pih: FIRST_PIH, seller, lines, ...extra,
});

describe("ZATCA amounts match the bill (fit.ts)", () => {
  it("taxable X with X + VAT(X) equal to the paid total — or one halala off when no such X exists", () => {
    const sum = (x: Decimal) => x.plus(x.times(0.15).toDecimalPlaces(2, Decimal.ROUND_HALF_UP));
    for (const t of ["15.00", "0.01", "999.99", "1234.56"]) expect(sum(taxableFor(new Decimal(t), new Decimal(15))).toFixed(2)).toBe(t);
    // 10.00 at 15%: 8.70 → 10.01, 8.69 → 9.99 — the halala goes to PayableRoundingAmount, the payable stays 10.00
    expect(sum(taxableFor(new Decimal("10.00"), new Decimal(15))).minus("10.00").abs().toNumber()).toBeLessThanOrEqual(0.01);
    let exact = 0; for (let c = 1; c <= 10000; c++) { const t = new Decimal(c).div(100); if (sum(taxableFor(t, new Decimal(15))).eq(t)) exact++; }
    expect(exact).toBeGreaterThan(8000);
  });

  it("a VAT-inclusive bill of 15.00 is 15.00 on the invoice (it was 15.01)", () => {
    const f = fitBill([{ inc: "10.0000", cat: "S", rate: 15 }, { inc: "5.0000", cat: "S", rate: 15 }], []);
    const inv = base([
      { name: "a", quantity: 1, price: "8.6957", net: f.nets[0], cat: "S", rate: 15 },
      { name: "b", quantity: 1, price: "4.3478", net: f.nets[1], cat: "S", rate: 15 },
    ], { payable: "15.00" });
    const t = totals(inv);
    expect(t.taxInclusive.toFixed(2)).toBe("15.00");
    expect(t.rounding.toFixed(2)).toBe("0.00");
    expect(invoiceXml(inv)).not.toContain("PayableRoundingAmount");
  });

  it("shipping and other charges are on the invoice, with the VAT inside them", () => {
    const f = fitBill([{ inc: "115.0000", cat: "S", rate: 15 }], [{ reason: "Shipping", inc: "23" }, { reason: "Packing", inc: "0" }]);
    expect(f.charges).toHaveLength(1);
    const inv = base([{ name: "a", quantity: 1, price: 100, net: f.nets[0], cat: "S", rate: 15 }], { charges: f.charges, payable: "138.00" });
    const t = totals(inv);
    expect(t.charges.toFixed(2)).toBe("20.00");
    expect(t.taxInclusive.toFixed(2)).toBe("138.00");
    const xml = invoiceXml(inv);
    expect(xml).toContain("<cbc:ChargeIndicator>true</cbc:ChargeIndicator><cbc:AllowanceChargeReasonCode>ZZZ</cbc:AllowanceChargeReasonCode><cbc:AllowanceChargeReason>Shipping</cbc:AllowanceChargeReason><cbc:Amount currencyID=\"SAR\">20.00</cbc:Amount>");
    expect(xml).toContain("<cbc:ChargeTotalAmount currencyID=\"SAR\">20.00</cbc:ChargeTotalAmount>");
  });

  it("the charges take the principal supply as the bill picks it (each zero-rated category on its own)", () => {
    // standard 100, zero-rated A 60, zero-rated B 60: the bill (computeTotals) charges VAT on shipping — so does the XML
    const items = [{ inc: "100", cat: "S" as const, rate: 15, supply: "15.00" }, { inc: "60", cat: "Z" as const, rate: 0, code: "VATEX-SA-35", supply: "0|7" }, { inc: "60", cat: "Z" as const, rate: 0, code: "VATEX-SA-35", supply: "0|8" }];
    expect(fitBill(items, [{ reason: "Shipping", inc: "23" }]).charges[0]).toMatchObject({ cat: "S" });
    // without the bill's grouping the XML category decides (the two zero-rated lines are one category of 120)
    expect(fitBill(items.map(({ supply: _s, ...i }) => i), [{ reason: "Shipping", inc: "23" }]).charges[0]).toMatchObject({ cat: "Z" });
  });

  it("round-off goes to PayableRoundingAmount and the payable is the grand total", () => {
    const f = fitBill([{ inc: "14.6000", cat: "S", rate: 15 }], []);
    const inv = base([{ name: "a", quantity: 2, price: "6.3478", net: f.nets[0], cat: "S", rate: 15 }], { payable: "15.00" });
    const t = totals(inv);
    // 14.60 has no exact X at 15% (12.70 → 14.61, 12.69 → 14.59): the nearest is kept and the cent joins the round-off
    expect(t.taxInclusive.toFixed(2)).toBe("14.61");
    expect(t.rounding.toFixed(2)).toBe("0.39");
    expect(t.taxInclusive.plus(t.rounding).toFixed(2)).toBe("15.00");
    expect(invoiceXml(inv)).toContain("<cbc:PayableRoundingAmount currencyID=\"SAR\">0.39</cbc:PayableRoundingAmount><cbc:PayableAmount currencyID=\"SAR\">15.00</cbc:PayableAmount>");
  });

  it("each line's net is quantity × price, or the price is the whole line over its quantity", () => {
    const f = fitBill([{ inc: "10.0000", cat: "S", rate: 15 }], []);
    const xml = invoiceXml(base([{ name: "a", quantity: 3, price: "2.8986", net: f.nets[0], cat: "S", rate: 15 }]));
    const net = xml.match(/<cac:InvoiceLine>.*?<cbc:LineExtensionAmount currencyID="SAR">([\d.]+)</)![1]!;
    const price = xml.match(/<cbc:PriceAmount currencyID="SAR">([\d.]+)</)![1]!;
    const baseQty = xml.match(/<cbc:BaseQuantity[^>]*>([\d.]+)</)?.[1] ?? "1";
    expect(new Decimal(3).times(new Decimal(price).div(baseQty)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)).toBe(net);
  });

  it("the signed QR carries the fitted totals, and they print", () => {
    const key = newPrivateKey();
    const f = fitBill([{ inc: "15.0000", cat: "S", rate: 15 }], []);
    const inv = base([{ name: "a", quantity: 1, price: "13.0435", net: f.nets[0], cat: "S", rate: 15 }], { payable: "15.00" });
    const cert = testCertificate(key);
    const signed = signInvoice(inv, key, cert, new Date("2026-12-04T07:00:00Z"));
    expect(qrOfXml(signed.xml)).toBe(signed.qr);
    expect(qrTotals(signed.qr)).toEqual({ totalWithVat: "15.00", vat: "1.96" });
    expect(xmlTotals(signed.xml)).toEqual({ taxable: "13.04", vat: "1.96", payable: "15.00" });
  });
});

describe("B2B invoices print ZATCA's QR only once cleared", () => {
  it("simplified prints at once; standard waits for clearance", () => {
    expect(zatcaPrintable({ kind: "simplified", qr: "OWN", clearedXml: null, status: "pending" })).toEqual({ qr: "OWN", pending: null });
    expect(zatcaPrintable({ kind: "standard", qr: "OWN", clearedXml: null, status: "pending" })).toMatchObject({ qr: null, phase1: true, pending: expect.stringMatching(/Awaiting/) });
    expect(zatcaPrintable({ kind: "standard", qr: "OWN", clearedXml: null, status: "rejected" })!.phase1).toBeUndefined();
    expect(zatcaPrintable({ kind: "standard", qr: "OWN", clearedXml: null, status: "rejected" })!.pending).toMatch(/Rejected/);
    // cleared, but ZATCA answered 409 "already cleared" and sent no copy back: its own signed QR, not "Awaiting" forever
    expect(zatcaPrintable({ kind: "standard", qr: "OWN", clearedXml: null, status: "cleared" })).toEqual({ qr: "OWN", pending: null });
    const cleared = `<Invoice><cac:AdditionalDocumentReference><cbc:ID>QR</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">ZATCAQR==</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference></Invoice>`;
    expect(zatcaPrintable({ kind: "standard", qr: "OWN", clearedXml: cleared, status: "cleared" })).toEqual({ qr: "ZATCAQR==", pending: null });
  });
});

