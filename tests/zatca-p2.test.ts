import { describe, it, expect } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import { C14nCanonicalization, ExclusiveCanonicalization } from "xml-crypto";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { b64, parse, unb64, oidString } from "../src/lib/zatca/der";
import { testCertificate } from "./zatca-fixtures";
import { buildCsr, newPrivateKey, readCertificate, spki, verifyBytes } from "../src/lib/zatca/csr";
import { FIRST_PIH, invoiceXml, hashedForm, totals, type ZatcaInvoice } from "../src/lib/zatca/ubl";
import { invoiceHash, readTlv, signInvoice, signedProperties, signingTime } from "../src/lib/zatca/sign";

/**
 * ZATCA Phase 2 stamp (docs/modules/tax-and-invoice-templates.md §ZATCA), checked against an independent XML
 * canonicaliser (xml-crypto): the hash we take of our own string must equal C14N of the parsed document with ZATCA's
 * three nodes removed, and the SignedProperties digest must equal the exclusive C14N of that node in the document.
 */

const seller = { name: "Riyadh Mobiles", vatNumber: "399999999900003", crn: "1010010000", address: { street: "King Fahd Road", building: "1234", district: "Al Olaya", city: "Riyadh", postalZone: "12345" } };
const sample = (over: Partial<ZatcaInvoice> = {}): ZatcaInvoice => ({
  kind: "simplified", type: "invoice", id: "INV-0001", uuid: "3cf5ee18-ee25-44ea-a444-2c37ba7f28be", issueDate: "2026-11-24", issueTime: "14:30:00",
  currency: "SAR", icv: 1, pih: FIRST_PIH, seller, buyer: null, paymentCode: "10",
  lines: [{ name: "Phone case & cover <blue>", quantity: 2, price: "43.48", cat: "S", rate: 15 }, { name: "Bread", quantity: 1, price: 10, cat: "E", rate: 0, exemptionCode: "VATEX-SA-29" }],
  ...over,
});

function strip(doc: Document) {
  const drop = (els: ArrayLike<Element>, keep?: (e: Element) => boolean) => Array.from(els).filter((e) => !keep || keep(e)).forEach((e) => e.parentNode!.removeChild(e));
  drop(doc.getElementsByTagName("ext:UBLExtensions") as unknown as ArrayLike<Element>);
  drop(doc.getElementsByTagName("cac:Signature") as unknown as ArrayLike<Element>);
  drop(doc.getElementsByTagName("cac:AdditionalDocumentReference") as unknown as ArrayLike<Element>, (e) => e.getElementsByTagName("cbc:ID")[0]?.textContent === "QR");
}

describe("ZATCA Phase 2", () => {
  it("FIRST_PIH is base64 of the hex SHA-256 of \"0\"", () => {
    const hex = Array.from(sha256(new TextEncoder().encode("0")), (x) => x.toString(16).padStart(2, "0")).join("");
    expect(FIRST_PIH).toBe(btoa(hex));
  });

  it("builds a CSR ZATCA can read: template, SAN fields, a valid signature", () => {
    const key = newPrivateKey();
    const { pem, forApi } = buildCsr(key, { commonName: "POS-1", serialNumber: "1-Quikpair|2-POS|3-0001", orgUnit: "Riyadh Branch", org: "Riyadh Mobiles", vatNumber: "399999999900003", invoiceTypes: "1100", address: "King Fahd Road, Riyadh", industry: "Retail" }, "sandbox");
    expect(atob(forApi)).toBe(pem);
    const der = unb64(pem.replace(/-----[^-]+-----/g, ""));
    const [csr] = parse(der);
    const [info, alg, sig] = csr!.children;
    expect(oidString(alg!.children[0]!.body)).toBe("1.2.840.10045.4.3.2");
    expect(secp256k1.verify(sig!.body.slice(1), info!.raw, secp256k1.getPublicKey(key, false), { format: "der" })).toBe(true);
    const text = new TextDecoder("latin1").decode(der);
    for (const v of ["TSTZATCA-Code-Signing", "399999999900003", "1-Quikpair|2-POS|3-0001", "1100", "Riyadh Branch"]) expect(text).toContain(v);
  });

  it("reads the certificate's issuer, serial, public key and signature", () => {
    const key = newPrivateKey();
    const c = readCertificate(btoa(testCertificate(key))); // as ZATCA's binarySecurityToken
    expect(c.issuer).toBe("CN=TSZEINVOICE-SubCA-1, DC=extgazt, DC=gov, DC=local");
    expect(c.serialNumber).toBe(String(0x138801));
    expect(c.notAfter?.toISOString()).toBe("2031-01-01T00:00:00.000Z");
    expect(b64(c.publicKey)).toBe(b64(spki(secp256k1.getPublicKey(key, false))));
  });

  it("the hash is C14N of the document without ZATCA's three nodes", () => {
    const key = newPrivateKey(); const cert = testCertificate(key);
    for (const inv of [sample(), sample({ kind: "standard", type: "credit", billingRef: { id: "INV-0001", issueDate: "2026-11-20" }, reason: "Returned", deliveryDate: "2026-11-24", buyer: { name: "Jeddah Traders", vatNumber: "311111111100003", address: { street: "Tahlia", building: "4321", district: "Rawdah", city: "Jeddah", postalZone: "23435" } } })]) {
      const s = signInvoice(inv, key, cert, new Date("2026-11-24T11:30:00Z"));
      expect(s.hash).toBe(invoiceHash(hashedForm(invoiceXml(inv))));
      const doc = new DOMParser().parseFromString(s.xml, "text/xml");
      strip(doc as unknown as Document);
      const canon = new C14nCanonicalization().process(doc.documentElement as never, {});
      expect(canon).toBe(hashedForm(invoiceXml(inv)));
      expect(b64(sha256(new TextEncoder().encode(canon)))).toBe(s.hash);
      // the signature is over the hash bytes, with the certificate's key
      expect(verifyBytes(s.signature, unb64(s.hash), secp256k1.getPublicKey(key, false))).toBe(true);
      // SignedProperties: digested exactly as it sits in the document (exclusive C14N)
      const full = new DOMParser().parseFromString(s.xml, "text/xml");
      const sp = full.getElementsByTagName("xades:SignedProperties")[0]!;
      const c = readCertificate(cert);
      const certDigest = btoa(Array.from(sha256(new TextEncoder().encode(c.base64)), (x) => x.toString(16).padStart(2, "0")).join(""));
      expect(new ExclusiveCanonicalization().process(sp as never, {})).toBe(signedProperties(signingTime(new Date("2026-11-24T11:30:00Z")), certDigest, c));
      expect(s.xml).toContain(`<ds:X509Certificate>${c.base64}</ds:X509Certificate>`);
    }
  });

  it("Phase 2 QR: tags 1–9 for simplified, 1–8 for standard", () => {
    const key = newPrivateKey(); const cert = testCertificate(key); const c = readCertificate(cert);
    const s = signInvoice(sample(), key, cert, new Date());
    const f = readTlv(s.qr); const t = (i: number) => new TextDecoder().decode(f[i]);
    expect([t(0), t(1), t(2), t(3), t(4), t(5), t(6)]).toEqual(["Riyadh Mobiles", "399999999900003", "2026-11-24T14:30:00", "110.00", "13.04", s.hash, s.signature]);
    expect(b64(f[7]!)).toBe(b64(c.publicKey));
    expect(b64(f[8]!)).toBe(b64(c.signature));
    expect(s.xml).toContain(`<cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${s.qr}</cbc:EmbeddedDocumentBinaryObject>`);
    expect(readTlv(signInvoice(sample({ kind: "standard" }), key, cert, new Date()).qr)).toHaveLength(8);
  });

  it("amounts: lines to 2 places, VAT per category, exemption reasons", () => {
    const t = totals(sample());
    expect([t.lineExtension.toFixed(2), t.tax.toFixed(2), t.taxInclusive.toFixed(2)]).toEqual(["96.96", "13.04", "110.00"]);
    const xml = invoiceXml(sample());
    expect(xml).toContain('<cbc:InvoiceTypeCode name="0200000">388</cbc:InvoiceTypeCode>');
    expect(xml).toContain("<cbc:TaxExemptionReasonCode>VATEX-SA-29</cbc:TaxExemptionReasonCode>");
    expect(xml).toContain("Phone case &amp; cover &lt;blue&gt;");
    expect(invoiceXml(sample({ kind: "standard", type: "debit", reason: "Price increase" }))).toContain('<cbc:InvoiceTypeCode name="0100000">383</cbc:InvoiceTypeCode>');
  });
});
