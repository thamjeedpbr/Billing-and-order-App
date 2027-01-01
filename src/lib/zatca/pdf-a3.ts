import { AFRelationship, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";
import { sha256 } from "@noble/hashes/sha2.js";

/**
 * The e-invoice PDF a Saudi B2B buyer asks for (docs/modules/tax-and-invoice-templates.md §E-invoice PDF): the printed
 * invoice as PDF/A-3b with the ZATCA XML attached inside it, so it shows in the reader's Attachments panel (paperclip).
 * Takes the PDF Chromium printed; everything here is bytes in, bytes out — no browser, no database.
 */

/** sRGB (ICC v4, 588 bytes, "No copyright, use freely"): PDF/A needs the colours' meaning inside the file. */
const SRGB_ICC =
  "AAACTGxjbXMEQAAAbW50clJHQiBYWVogB+oADAAPAAoALQA3YWNzcEFQUEwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y1sY21zAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" +
  "AAAAAAAAAAAAAAAAAAAAAAAAALZGVzYwAAAQgAAAA2Y3BydAAAAUAAAABMd3RwdAAAAYwAAAAUY2hhZAAAAaAAAAAsclhZWgAAAcwAAAAUYlhZWgAAAeAAAAAUZ1hZWgAAAfQAAAAUclRSQwAAAggA" +
  "AAAgZ1RSQwAAAggAAAAgYlRSQwAAAggAAAAgY2hybQAAAigAAAAkbWx1YwAAAAAAAAABAAAADGVuVVMAAAAaAAAAHABzAFIARwBCACAAYgB1AGkAbAB0AC0AaQBuAABtbHVjAAAAAAAAAAEAAAAMZW" +
  "5VUwAAADAAAAAcAE4AbwAgAGMAbwBwAHkAcgBpAGcAaAB0ACwAIAB1AHMAZQAgAGYAcgBlAGUAbAB5WFlaIAAAAAAAAPbWAAEAAAAA0y1zZjMyAAAAAAABDEIAAAXe///zJQAAB5MAAP2Q///7of//" +
  "/aIAAAPcAADAblhZWiAAAAAAAABvoAAAOPUAAAOQWFlaIAAAAAAAACSfAAAPhAAAtsNYWVogAAAAAAAAYpcAALeHAAAY2XBhcmEAAAAAAAMAAAACZmYAAPKnAAANWQAAE9AAAApbY2hybQAAAAAAAw" +
  "AAAACj1wAAVHsAAEzNAACZmgAAJmYAAA9c";

const pick = (xml: string, re: RegExp) => xml.match(re)?.[1]?.trim() ?? null;

/** ZATCA's file name: <seller VAT>_<issue date>T<issue time>_<invoice number> (no extension), from the signed XML itself. */
export function einvoiceFileName(signed: string): string | null {
  const xml = signed.replace(/<ext:UBLExtensions[\s\S]*?<\/ext:UBLExtensions>/, ""); // the signature has IDs of its own
  const seller = pick(xml, /<cac:AccountingSupplierParty>([\s\S]*?)<\/cac:AccountingSupplierParty>/);
  const vat = seller && pick(seller, /<cac:PartyTaxScheme>\s*<cbc:CompanyID[^>]*>([^<]+)</);
  // the invoice's own ID, date and time come before any party or reference
  const head = xml.slice(0, xml.indexOf("<cac:") > 0 ? xml.indexOf("<cac:") : xml.length);
  const id = pick(head, /<cbc:ID[^>]*>([^<]+)</), date = pick(head, /<cbc:IssueDate>([^<]+)</), time = pick(head, /<cbc:IssueTime>([^<]+)</);
  if (!vat || !id || !date || !time) return null;
  const no = id.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `${vat}_${date.replace(/-/g, "")}T${time.replace(/\D/g, "").slice(0, 6)}_${no || "invoice"}`;
}

const esc = (v: string) => v.replace(/[^\t\n\r -퟿-�]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const iso = (d: Date) => `${d.toISOString().slice(0, 19)}Z`;
const PRODUCER = "Quikpair";

/** XMP metadata: says the file is PDF/A-3b, and repeats the Info dictionary word for word (PDF/A wants them equal). */
const xmp = (title: string, author: string, at: Date) => `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
<pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>
<dc:format>application/pdf</dc:format><dc:title><rdf:Alt><rdf:li xml:lang="x-default">${esc(title)}</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>${esc(author)}</rdf:li></rdf:Seq></dc:creator>
<xmp:CreatorTool>${PRODUCER}</xmp:CreatorTool><xmp:CreateDate>${iso(at)}</xmp:CreateDate><xmp:ModifyDate>${iso(at)}</xmp:ModifyDate><pdf:Producer>${PRODUCER}</pdf:Producer>
</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;

/** The printed PDF + the XML → one PDF/A-3b file that opens with its Attachments panel showing. */
export async function pdfA3WithXml(pdf: Uint8Array, o: { xml: string; xmlName: string; title: string; author: string; at?: Date }): Promise<Uint8Array> {
  const at = new Date(Math.floor((o.at ?? new Date()).getTime() / 1000) * 1000);
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const { context: cx, catalog } = doc;
  const clean = (v: string) => v.replace(/[^ -퟿-�]/g, " ").trim();
  const title = clean(o.title), author = clean(o.author);

  // Info and XMP must say the same; Chromium's own entries go
  cx.trailerInfo.Info = cx.register(cx.obj({}));
  doc.setTitle(title); doc.setAuthor(author); doc.setCreator(PRODUCER); doc.setProducer(PRODUCER);
  doc.setCreationDate(at); doc.setModificationDate(at);
  catalog.set(PDFName.of("Metadata"), cx.register(cx.stream(new TextEncoder().encode(xmp(title, author, at)), { Type: "Metadata", Subtype: "XML" })));

  // what the RGB numbers mean
  const icc = cx.register(cx.flateStream(Uint8Array.from(atob(SRGB_ICC), (c) => c.charCodeAt(0)), { N: 3 }));
  catalog.set(PDFName.of("OutputIntents"), cx.obj([{ Type: "OutputIntent", S: "GTS_PDFA1", OutputConditionIdentifier: PDFHexString.fromText("sRGB IEC61966-2.1"), Info: PDFHexString.fromText("sRGB IEC61966-2.1"), DestOutputProfile: icc }]));

  // nothing that runs or that only shows on screen: links must be printable, and pictures not smoothed
  for (const k of ["OpenAction", "AA", "JavaScript"]) catalog.delete(PDFName.of(k));
  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    for (let i = 0; annots && i < annots.size(); i++) annots.lookup(i, PDFDict).set(PDFName.of("F"), PDFNumber.of(4));
  }
  for (const [, obj] of cx.enumerateIndirectObjects()) if (obj instanceof PDFRawStream) obj.dict.delete(PDFName.of("Interpolate"));

  const bytes = new TextEncoder().encode(o.xml);
  await doc.attach(bytes, o.xmlName, { mimeType: "application/xml", description: "Signed ZATCA e-invoice (XML)", creationDate: at, modificationDate: at, afRelationship: AFRelationship.Data });
  catalog.set(PDFName.of("PageMode"), PDFName.of("UseAttachments"));

  const id = PDFHexString.of([...sha256(bytes).slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join(""));
  cx.trailerInfo.ID = cx.obj([id, id]);
  return doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
}
