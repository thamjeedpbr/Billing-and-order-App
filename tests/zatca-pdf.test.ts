import { describe, it, expect, vi } from "vitest";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";

vi.mock("server-only", () => ({}));
import { einvoiceFileName, pdfA3WithXml } from "@/lib/zatca/pdf-a3";
import { einvoiceXml } from "@/lib/services/zatca-pdf";
import { zatcaPdfReady } from "@/lib/zatca/labels";

const XML = `<?xml version="1.0" encoding="UTF-8"?><Invoice><ext:UBLExtensions><ext:UBLExtension><sac:SignatureInformation><cbc:ID>urn:oasis:signature:1</cbc:ID></sac:SignatureInformation></ext:UBLExtension></ext:UBLExtensions><cbc:ProfileID>reporting:1.0</cbc:ProfileID><cbc:ID>INV/2026-0042</cbc:ID><cbc:UUID>u</cbc:UUID><cbc:IssueDate>2026-12-14</cbc:IssueDate><cbc:IssueTime>03:17:29Z</cbc:IssueTime>
<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>OLD-1</cbc:ID></cac:InvoiceDocumentReference></cac:BillingReference>
<cac:AccountingSupplierParty><cac:Party><cac:PartyIdentification><cbc:ID schemeID="CRN">1010</cbc:ID></cac:PartyIdentification><cac:PartyTaxScheme><cbc:CompanyID>300002788510003</cbc:CompanyID></cac:PartyTaxScheme></cac:Party></cac:AccountingSupplierParty>
<cac:AccountingCustomerParty><cac:Party><cac:PartyTaxScheme><cbc:CompanyID>311111111100003</cbc:CompanyID></cac:PartyTaxScheme></cac:Party></cac:AccountingCustomerParty><x>شاحن</x></Invoice>`;

describe("e-invoice PDF", () => {
  it("names the file as ZATCA does: seller VAT, date T time, invoice number", () => {
    expect(einvoiceFileName(XML)).toBe("300002788510003_20261214T031729_INV-2026-0042");
    expect(einvoiceFileName("<Invoice/>")).toBeNull();
  });

  it("is made only from a valid e-invoice: a B2B bill once cleared, a B2C bill once signed", () => {
    const z = (kind: string, status: string, clearedXml: string | null = null) => ({ kind, status, clearedXml, qr: "Q", xml: "<own/>" });
    expect(einvoiceXml(z("standard", "cleared", "<cleared/>"))).toEqual({ xml: "<cleared/>" });
    expect(einvoiceXml(z("standard", "cleared"))).toEqual({ xml: "<own/>" }); // ZATCA answered 409: cleared, copy lost
    expect(einvoiceXml(z("simplified", "pending"))).toEqual({ xml: "<own/>" });
    for (const status of ["pending", "error", "rejected"]) expect(einvoiceXml(z("standard", status))).toHaveProperty("wait");
    expect(einvoiceXml(z("simplified", "rejected"))).toHaveProperty("wait");
    expect(einvoiceXml(null)).toHaveProperty("wait");
    // the button follows the same rule
    for (const kind of ["standard", "simplified"]) for (const status of ["pending", "error", "reported", "cleared", "warning", "rejected"])
      expect(zatcaPdfReady({ kind, status })).toBe("xml" in einvoiceXml(z(kind, status)));
  });

  it("attaches the XML byte for byte and carries what PDF/A-3b needs", async () => {
    const src = await PDFDocument.create(); src.addPage([595, 842]);
    const at = new Date("2026-12-14T03:17:29.500Z");
    const out = await pdfA3WithXml(await src.save(), { xml: XML, xmlName: "a.xml", title: "INV & <42>", author: "شركة", at });
    const doc = await PDFDocument.load(out, { updateMetadata: false });
    const cat = doc.catalog, get = (d: PDFDict, k: string) => d.lookup(PDFName.of(k));
    expect(get(cat, "PageMode")).toBe(PDFName.of("UseAttachments"));

    const spec = (get(cat, "AF") as PDFArray).lookup(0, PDFDict);
    expect(get(spec, "AFRelationship")).toBe(PDFName.of("Data"));
    expect((get(spec, "UF") as PDFHexString).decodeText()).toBe("a.xml");
    const names = get(get(get(cat, "Names") as PDFDict, "EmbeddedFiles") as PDFDict, "Names") as PDFArray;
    expect(names.lookup(1)).toBe(spec);
    const file = get(get(spec, "EF") as PDFDict, "F") as PDFRawStream;
    expect(new TextDecoder().decode(decodePDFRawStream(file).decode())).toBe(XML);

    const meta = new TextDecoder().decode((get(cat, "Metadata") as PDFRawStream).contents);
    expect(meta).toContain("<pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>");
    expect(meta).toContain("INV &amp; &lt;42&gt;");
    expect(meta).toContain("<xmp:ModifyDate>2026-12-14T03:17:29Z</xmp:ModifyDate>");
    expect([doc.getTitle(), doc.getAuthor(), doc.getModificationDate()?.toISOString()]).toEqual(["INV & <42>", "شركة", "2026-12-14T03:17:29.000Z"]);
    expect((get(cat, "OutputIntents") as PDFArray).size()).toBe(1);
    expect((doc.context.trailerInfo.ID as PDFArray).size()).toBe(2);
  });
});
