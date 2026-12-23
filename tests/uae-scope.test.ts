import { describe, it, expect } from "vitest";
import { AE_EXPORT, AE_NOT_SUBJECT, einvScope, peppolIdOf, uaeGstType, uaeTaxProblem } from "../src/lib/uae/scope";
import { pintAeXml } from "../src/lib/uae/pint-ae";
import { practiceConnector } from "../src/lib/uae/providers";

/** docs/37 §1.4 / §6.4 — which UAE bills go as e-invoices, and the customer form's TRN rule. */
const c = (o: Partial<Parameters<typeof einvScope>[0] & object> = {}) => ({ isDefault: false, entityType: "individual", taxNumber: null, gstType: "unregistered", einvExcluded: false, ...o });

describe("UAE e-invoice scope", () => {
  it("sends bills to businesses, never to consumers or the walk-in customer", () => {
    expect(einvScope(c({ isDefault: true, taxNumber: "100123456700003" }))).toMatchObject({ send: false, why: "walk_in" });
    expect(einvScope(c())).toMatchObject({ send: false, why: "consumer" });
    expect(einvScope(null)).toMatchObject({ send: false });
    const b2b = einvScope(c({ entityType: "business", taxNumber: "100 1234 5670 0003", gstType: "regular" }));
    expect(b2b).toMatchObject({ send: true, kind: "b2b", endpoint: "1001234567", trn: "100123456700003" });
    expect(peppolIdOf(b2b as never)).toBe("0235:1001234567");
    // a person with a TRN (a sole trader) is a business for e-invoicing
    expect(einvScope(c({ taxNumber: "100123456700003" }))).toMatchObject({ send: true, kind: "b2b" });
  });

  it("sends a business without a TRN and an export to the Ministry's predefined addresses", () => {
    expect(einvScope(c({ entityType: "business" }))).toMatchObject({ send: true, kind: "not_registered", endpoint: AE_NOT_SUBJECT, trn: null });
    expect(einvScope(c({ entityType: "business", gstType: "export" }))).toMatchObject({ send: true, kind: "export", endpoint: AE_EXPORT });
    expect(einvScope(c({ gstType: "export" }))).toMatchObject({ send: false, why: "consumer" }); // a person abroad = B2C
  });

  it("leaves out the same VAT tax group", () => {
    expect(einvScope(c({ entityType: "business", taxNumber: "100123456700003", einvExcluded: true }))).toMatchObject({ send: false, why: "excluded" });
  });

  it("a VAT-registered business must give a valid TRN", () => {
    expect(uaeTaxProblem({ entityType: "business", taxNumber: null, gstType: "regular" })?.message).toMatch(/needs its TRN/);
    expect(uaeTaxProblem({ entityType: "business", taxNumber: null, gstType: "unregistered" })).toBeNull();
    expect(uaeTaxProblem({ entityType: "business", taxNumber: "12345", gstType: "unregistered" })?.message).toMatch(/15 digits starting with 100/);
    expect(uaeTaxProblem({ entityType: "individual", taxNumber: null, gstType: "regular" })).toBeNull();
    expect(uaeGstType({ taxNumber: "100123456700003", gstType: "unregistered" })).toBe("regular");
    expect(uaeGstType({ taxNumber: null, gstType: "unregistered" })).toBe("unregistered");
  });

  it("puts the predefined address in the file, and the practice provider takes it", async () => {
    const xml = pintAeXml({ type: "invoice", id: "INV-1", uuid: "0b0c5a3e-8f1d-5c11-9a55-0242ac120002", issueDate: "2026-12-04", currency: "AED",
      seller: { name: "Seller", trn: "100223344500003" }, buyer: { name: "Small Shop", trn: null, endpoint: AE_NOT_SUBJECT },
      lines: [{ name: "Item", quantity: 1, unitCode: "C62", price: 100, cat: "S", rate: 5 }] });
    expect(xml).toMatch(/<cac:AccountingCustomerParty><cac:Party><cbc:EndpointID schemeID="0235">9900000098<\/cbc:EndpointID>/);
    expect(xml.split("<cac:AccountingCustomerParty>")[1]!.split("</cac:AccountingCustomerParty>")[0]).not.toContain("PartyTaxScheme");
    const p = practiceConnector();
    expect(await p.send({ xml: xml.replace("<cbc:ProfileID>", "<cbc:ProfileID>"), docNo: "INV-1", kind: "invoice", buyerTrn: "", buyerEndpoint: "0235:9900000098" })).toMatchObject({ state: "delivered" });
    expect(await p.send({ xml, docNo: "INV-1", kind: "invoice", buyerTrn: "" })).toMatchObject({ state: "rejected" });
  });
});
