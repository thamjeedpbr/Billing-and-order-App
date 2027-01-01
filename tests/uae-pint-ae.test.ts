import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { brokenRules } from "./pint-ae-rules";
import { exemptCodeOf, gtinOf, pintAeProblems, pintAeTotals, pintAeXml, rcGoodsOf, type AeLine, type PintAeInvoice } from "../src/lib/uae/pint-ae";
import { AE_EXPORT, AE_NOT_SUBJECT } from "../src/lib/uae/scope";
import { uaeIdProblem } from "../src/lib/uae/legal-id";

/** docs/37 U1: the PINT AE file against the published rules (tests/pint-ae-rules.ts), and the check before sending. */
const line = (o: Partial<AeLine> = {}): AeLine => ({ name: "Phone <128GB>", quantity: 2, unitCode: "C62", price: "1000", cat: "S", rate: 5, ...o });
const TL = { type: "TL" as const, id: "CN-1234567", authority: "Dubai Economy and Tourism" };
const inv = (o: Partial<PintAeInvoice> = {}): PintAeInvoice => ({
  type: "invoice", id: "INV-0007", uuid: "0b0c5a3e-8f1d-5c11-9a55-0242ac120002", issueDate: "2026-12-23", currency: "AED", paymentCode: "10",
  seller: { name: "Dubai Mobiles LLC", trn: "100123456700003", street: "Al Fahidi St 4", city: "Dubai", emirate: "DXB", legalId: TL },
  buyer: { name: "Sharjah Traders & Co", trn: "100765432100003", street: "King Faisal St", city: "Sharjah", emirate: "SHJ" },
  lines: [line()], ...o,
});
const credit = { type: "credit" as const, creditReason: "DL8.61.1.D", billingRef: { id: "INV-0001", issueDate: "2026-12-01" } };
const noTrn = { ...inv().buyer, trn: null, endpoint: AE_NOT_SUBJECT, legalId: { type: "EID" as const, id: "784199012345678" } };
const abroad = { name: "Muscat LLC", endpoint: AE_EXPORT, street: "Ruwi St", city: "Muscat", emirate: "Muscat", country: "OM" };
const exempt = line({ name: "Flat rent", cat: "E", rate: 0, exemptCode: "DL8.46.2" });

const CASES: Record<string, PintAeInvoice> = {
  "ordinary bill": inv(),
  "bill discount, shipping, other charge and round-off": inv({ lines: [line({ quantity: 3, price: "31.4286", gross: "33.3333", net: "94.29" }), line({ price: "10", quantity: 1 })], charges: [{ reason: "Shipping", reasonCode: "SAA", net: "9.52", cat: "S", rate: 5 }, { reason: "Packing", net: "1", cat: "S", rate: 5 }], payable: "120" }),
  "standard, zero-rated and exempt together": inv({ lines: [line(), line({ cat: "Z", rate: 0 }), exempt] }),
  "return": inv({ ...credit }),
  "return of a USD bill": inv({ ...credit, currency: "USD", aedRate: "3.6725" }),
  "USD bill with shipping": inv({ currency: "USD", aedRate: "3.6725", charges: [{ reason: "Shipping", net: "20", cat: "S", rate: 5 }] }),
  "customer not VAT-registered": inv({ buyer: noTrn }),
  "export": inv({ buyer: abroad, flags: { exports: true }, lines: [line({ cat: "Z", rate: 0 })] }),
  "free zone": inv({ flags: { freeZone: true } }),
  "margin scheme": inv({ flags: { marginScheme: true }, lines: [line({ cat: "N" })] }),
  "margin scheme with a zero-rated item": inv({ flags: { marginScheme: true }, lines: [line({ cat: "N" }), line({ cat: "Z", rate: 0 })] }),
  "margin scheme with shipping": inv({ flags: { marginScheme: true }, lines: [line({ cat: "N" })], charges: [{ reason: "Shipping", net: "10", cat: "S", rate: 5 }] }),
  "reverse charge": inv({ lines: [line({ cat: "AE", rate: 5, goodsType: "DL8.48.8.2", gtin: "4006381333931" })] }),
  "all exempt (480)": inv({ lines: [exempt], charges: [{ reason: "Fee", net: "5", cat: "E", rate: 0, exemptCode: "DL8.46.2" }], buyer: { ...inv().buyer, legalId: TL } }),
  "credit note of an exempt bill (81)": inv({ ...credit, lines: [exempt], buyer: { ...inv().buyer, legalId: TL } }),
  "paid by bank transfer": inv({ paymentCode: "30", iban: "AE07 0331 2345 6789 0123 456" }),
  "goods with an HS code": inv({ lines: [line({ hsCode: "85171300", sku: "PH-1" })] }),
  "free item": inv({ lines: [line(), line({ price: 0, gross: "50" })] }),
  "quantity that does not divide": inv({ lines: [line({ quantity: "0.333", price: "28.5714", net: "9.52" }), line({ quantity: 7, price: "14.2857", net: "100" })] }),
};

describe("PINT AE file against the published rules", () => {
  for (const [name, x] of Object.entries(CASES)) it(name, () => {
    // PINT_AE_OUT=<folder> keeps the files, to run them through OpenPeppol's own Schematron (docs/37 §3)
    if (process.env.PINT_AE_OUT) writeFileSync(join(process.env.PINT_AE_OUT, `${name.replace(/[^\w]+/g, "-")}.xml`), pintAeXml(x));
    expect(brokenRules(pintAeXml(x))).toEqual([]);
    expect(pintAeProblems(x)).toEqual([]);
  });

  it("the margin-scheme flag is written only when the whole bill is under it", () => {
    const flag = (x: PintAeInvoice) => /<cbc:ProfileExecutionID>(\d+)</.exec(pintAeXml(x))![1];
    expect([flag(CASES["margin scheme"]!), flag(CASES["margin scheme with shipping"]!), flag(CASES["margin scheme with a zero-rated item"]!)]).toEqual(["00100000", "00000000", "00000000"]);
  });

  it("the checker itself notices what the old file got wrong", () => {
    const xml = pintAeXml(inv({ ...credit }));
    expect(brokenRules(xml.replace(/<cbc:UUID>.*?<\/cbc:UUID>/, ""))).toContain("IBR-193");
    expect(brokenRules(xml.replace(/<cac:DiscrepancyResponse>.*?<\/cac:DiscrepancyResponse>/, ""))).toContain("IBR-158/001");
    expect(brokenRules(xml.replace(/<cac:ItemPriceExtension>.*?<\/cac:ItemPriceExtension>/, ""))).toContain("IBR-104/194");
    expect(brokenRules(pintAeXml(inv()).replace(/<cbc:DueDate>.*?<\/cbc:DueDate>/, ""))).toContain("IBR-127");
    expect(brokenRules(pintAeXml(inv()).replace(">DXB<", ">Dubai<"))).toContain("IBR-128 seller");
  });

  it("says what the bill says: charges and round-off end at the bill's total", () => {
    const t = pintAeTotals(CASES["bill discount, shipping, other charge and round-off"]!);
    expect([t.net, t.tax, t.gross, t.payable, t.rounding].map((v) => v.toFixed(2))).toEqual(["114.81", "5.74", "120.55", "120.00", "-0.55"]);
  });

  it("codes: exempt supply, reverse charge goods, GTIN, IDs", () => {
    expect([exemptCodeOf("Exempt"), exemptCodeOf("Exempt - residential"), rcGoodsOf("Reverse charge - gold and diamonds"), rcGoodsOf("VAT 5% reverse charge (imported goods)")]).toEqual([null, "DL8.46.2", "DL8.48.8.1", null]);
    expect([gtinOf("4006381333931"), gtinOf("4006381333932"), gtinOf("SKU-1")]).toEqual(["4006381333931", null, null]);
    expect(uaeIdProblem({ type: "TL", id: "1" })?.field).toBe("authority");
    expect(uaeIdProblem({ type: "EID", id: "784-1990-1234567-8" })).toBeNull();
  });
});

describe("check before sending", () => {
  const says = (o: Partial<PintAeInvoice>, re: RegExp) => expect(pintAeProblems(inv(o)).join("\n")).toMatch(re);
  it("names what is missing and where", () => {
    says({ seller: { ...inv().seller, legalId: null } }, /trade licence number \(Settings › UAE/);
    says({ seller: { ...inv().seller, emirate: null, street: null } }, /shop's address, emirate \(Settings › Locations\)/);
    says({ buyer: { ...inv().buyer, city: null, emirate: null } }, /customer's city, emirate/);
    says({ buyer: { ...noTrn, legalId: null } }, /customer's trade licence or other ID/);
    says({ buyer: { ...abroad, country: undefined }, flags: { exports: true } }, /customer's country/);
    says({ currency: "USD" }, /rate from USD to AED/);
    says({ lines: [line({ rate: 10 })] }, /VAT must be 5%/);
    says({ lines: [line(), { ...exempt, exemptCode: null }] }, /which exempt supply/);
    says({ payable: "3000" }, /add up to 2100\.00 but the bill says 3000\.00/);
    says({ type: "credit", creditReason: "DL8.61.1.D" }, /The bill this credit note belongs to/);
  });
  it("every file the checker refuses has a problem the shop is told about", () => {
    const p = inv(), broken: PintAeInvoice[] = [
      inv({ seller: { ...p.seller, legalId: null } }), inv({ seller: { ...p.seller, trn: "100123456700001" } }), inv({ seller: { ...p.seller, city: null } }),
      inv({ buyer: { ...p.buyer, emirate: "Dubai" } }), inv({ buyer: { ...noTrn, legalId: null } }), inv({ buyer: noTrn, flags: { freeZone: true } }), inv({ currency: "USD" }),
      inv({ ...credit, creditReason: null }), inv({ ...credit, billingRef: null }), inv({ lines: [line({ cat: "AE" })] }), inv({ lines: [{ ...exempt, exemptCode: null }, line()] }), inv({ lines: [line({ rate: 15 })] }), inv({ lines: [] }),
      inv({ buyer: { ...abroad, country: "AE" }, flags: { exports: true } }), inv({ lines: [exempt] }),
    ];
    for (const x of broken) { expect(brokenRules(pintAeXml(x)).length).toBeGreaterThan(0); expect(pintAeProblems(x).length).toBeGreaterThan(0); }
  });
});
