import { sha256 } from "@noble/hashes/sha2.js";
import { b64, unb64 } from "./der";
import { readCertificate, signBytes, type CertInfo } from "./csr";
import { EXT_SLOT, QR_SLOT, el, esc, hashedForm, invoiceXml, totals, txt, type ZatcaInvoice } from "./ubl";

/**
 * ZATCA Phase 2 — the cryptographic stamp (Security Features Implementation Standards; docs/modules/
 * tax-and-invoice-templates.md §ZATCA):
 *   invoice hash   = base64 SHA-256 of the invoice without UBLExtensions, the QR reference and cac:Signature (C14N 1.1);
 *   signature      = ECDSA secp256k1 / SHA-256 (DER, base64) over the invoice hash's bytes;
 *   certificate    = the CSID certificate's base64; its digest and the SignedProperties digest are ZATCA-style
 *                    base64(hex(SHA-256(…)));
 *   QR (Phase 2)   = TLV tags 1–5 as Phase 1 plus 6 hash, 7 signature, 8 public key, 9 the CA's signature of the
 *                    certificate (simplified invoices and their notes).
 * Pure: the caller supplies the key, the certificate and the signing time.
 */
const enc = new TextEncoder();
const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
/** ZATCA's digest style for the certificate and SignedProperties: base64 of the lowercase hex SHA-256. */
const hexDigestB64 = (s: string) => btoa(hexOf(sha256(enc.encode(s))));

export const invoiceHash = (hashed: string) => b64(sha256(enc.encode(hashed)));

/** "YYYY-MM-DDTHH:mm:ss" in UTC, as ZATCA's samples write SigningTime. */
export const signingTime = (d: Date) => d.toISOString().slice(0, 19);

const DS = "http://www.w3.org/2000/09/xmldsig#";
const XADES = "http://uri.etsi.org/01903/v1.3.2#";
const SHA256 = "http://www.w3.org/2001/04/xmlenc#sha256";

/**
 * The SignedProperties element as it is digested — the exclusive-canonical form of the one in the document: xades
 * declared on itself, ds on each ds element. The document carries the very same bytes (sign() inserts this string).
 */
export function signedProperties(time: string, certDigest: string, cert: Pick<CertInfo, "issuer" | "serialNumber">) {
  const ds = (name: string, attrs: Record<string, string> | null, body: string) => el(`ds:${name}`, { "xmlns:ds": DS, ...(attrs ?? {}) }, body);
  return el("xades:SignedProperties", { "xmlns:xades": XADES, Id: "xadesSignedProperties" },
    el("xades:SignedSignatureProperties", null,
      txt("xades:SigningTime", time),
      el("xades:SigningCertificate", null, el("xades:Cert", null,
        el("xades:CertDigest", null, ds("DigestMethod", { Algorithm: SHA256 }, ""), ds("DigestValue", null, esc(certDigest))),
        el("xades:IssuerSerial", null, ds("X509IssuerName", null, esc(cert.issuer)), ds("X509SerialNumber", null, esc(cert.serialNumber)))))));
}

function ublExtensions(hash: string, signature: string, cert: CertInfo, props: string) {
  const xpath = (x: string) => el("ds:Transform", { Algorithm: "http://www.w3.org/TR/1999/REC-xpath-19991116" }, txt("ds:XPath", x));
  return el("ext:UBLExtensions", null, el("ext:UBLExtension", null,
    txt("ext:ExtensionURI", "urn:oasis:names:specification:ubl:dsig:enveloped:xades"),
    el("ext:ExtensionContent", null,
      el("sig:UBLDocumentSignatures", { "xmlns:sac": "urn:oasis:names:specification:ubl:schema:xsd:SignatureAggregateComponents-2", "xmlns:sbc": "urn:oasis:names:specification:ubl:schema:xsd:SignatureBasicComponents-2", "xmlns:sig": "urn:oasis:names:specification:ubl:schema:xsd:CommonSignatureComponents-2" },
        el("sac:SignatureInformation", null,
          txt("cbc:ID", "urn:oasis:names:specification:ubl:signature:1"),
          txt("sbc:ReferencedSignatureID", "urn:oasis:names:specification:ubl:signature:Invoice"),
          el("ds:Signature", { "xmlns:ds": DS, Id: "signature" },
            el("ds:SignedInfo", null,
              el("ds:CanonicalizationMethod", { Algorithm: "http://www.w3.org/2006/12/xml-c14n11" }),
              el("ds:SignatureMethod", { Algorithm: "http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256" }),
              el("ds:Reference", { Id: "invoiceSignedData", URI: "" },
                el("ds:Transforms", null,
                  xpath("not(//ancestor-or-self::ext:UBLExtensions)"),
                  xpath("not(//ancestor-or-self::cac:Signature)"),
                  xpath("not(//ancestor-or-self::cac:AdditionalDocumentReference[cbc:ID='QR'])"),
                  el("ds:Transform", { Algorithm: "http://www.w3.org/2006/12/xml-c14n11" })),
                el("ds:DigestMethod", { Algorithm: SHA256 }),
                txt("ds:DigestValue", hash)),
              el("ds:Reference", { Type: "http://www.w3.org/2000/09/xmldsig#SignatureProperties", URI: "#xadesSignedProperties" },
                el("ds:DigestMethod", { Algorithm: SHA256 }),
                txt("ds:DigestValue", hexDigestB64(props)))),
            txt("ds:SignatureValue", signature),
            el("ds:KeyInfo", null, el("ds:X509Data", null, txt("ds:X509Certificate", cert.base64))),
            el("ds:Object", null, el("xades:QualifyingProperties", { "xmlns:xades": XADES, Target: "signature" }, props))))))));
}

/** TLV: one tag byte, one length byte, the value. */
export function tlv(fields: Array<string | Uint8Array>): string {
  const parts: number[] = [];
  fields.forEach((f, i) => {
    const bytes = typeof f === "string" ? enc.encode(f) : f;
    if (bytes.length > 255) throw new Error(`ZATCA QR field ${i + 1} is longer than 255 bytes`);
    parts.push(i + 1, bytes.length, ...bytes);
  });
  return b64(Uint8Array.from(parts));
}

export type SignedInvoice = { xml: string; hash: string; signature: string; qr: string };

/** Sign an invoice: the complete XML ZATCA receives, its hash (the next invoice's PIH), and the QR text. */
export function signInvoice(inv: ZatcaInvoice, key: Uint8Array, certificate: string, at: Date): SignedInvoice {
  const cert = readCertificate(certificate);
  const xml = invoiceXml(inv);
  const hash = invoiceHash(hashedForm(xml));
  const signature = signBytes(unb64(hash), key);
  const props = signedProperties(signingTime(at), hexDigestB64(cert.base64), cert);
  const t = totals(inv);
  const qr = tlv([
    // tag 4 is the amount due (BT-115, ZATCA's invoiceTotal_QRCODE_INVALID check): after payable rounding and after any
    // advance deducted (the sandbox warns otherwise, though the SDK's advance sample shows TaxInclusiveAmount)
    inv.seller.name, inv.seller.vatNumber, `${inv.issueDate}T${inv.issueTime}`, t.payable.toFixed(2), t.tax.toFixed(2),
    hash, signature, cert.publicKey, ...(inv.kind === "simplified" ? [cert.signature] : []),
  ]);
  const qrRef = el("cac:AdditionalDocumentReference", null, txt("cbc:ID", "QR"), el("cac:Attachment", null, txt("cbc:EmbeddedDocumentBinaryObject", qr, { mimeCode: "text/plain" })));
  const sigRef = el("cac:Signature", null, txt("cbc:ID", "urn:oasis:names:specification:ubl:signature:Invoice"), txt("cbc:SignatureMethod", "urn:oasis:names:specification:ubl:dsig:enveloped:xades"));
  const full = `<?xml version="1.0" encoding="UTF-8"?>\n${xml.replace(EXT_SLOT, ublExtensions(hash, signature, cert, props)).replace(QR_SLOT, qrRef + sigRef)}`;
  return { xml: full, hash, signature, qr };
}

/** Read the TLV QR back (tests, and the invoice page's "what ZATCA sees"). */
export function readTlv(qr: string): Uint8Array[] {
  const b = unb64(qr); const out: Uint8Array[] = [];
  for (let i = 0; i < b.length;) { const n = b[i + 1]!; out[b[i]! - 1] = b.slice(i + 2, i + 2 + n); i += 2 + n; }
  return out;
}

/** The QR text inside an invoice XML — ZATCA's own, in a cleared standard invoice (the one the buyer must get). */
export function qrOfXml(xml: string): string | null {
  const m = xml.match(/<cbc:ID>\s*QR\s*<\/cbc:ID>\s*<cac:Attachment>\s*<cbc:EmbeddedDocumentBinaryObject[^>]*>\s*([A-Za-z0-9+/=\s]+?)\s*<\/cbc:EmbeddedDocumentBinaryObject>/);
  return m ? m[1]!.replace(/\s+/g, "") : null;
}

/** The totals a signed invoice carries: taxable (BT-109, charges included), VAT (BT-110) and amount due (BT-115). */
export function xmlTotals(xml: string): { taxable: string; vat: string; payable: string } | null {
  const pick = (re: RegExp) => xml.match(re)?.[1] ?? null;
  const taxable = pick(/<cbc:TaxExclusiveAmount[^>]*>([-\d.]+)</), vat = pick(/<cac:TaxTotal>\s*<cbc:TaxAmount[^>]*>([-\d.]+)</), payable = pick(/<cbc:PayableAmount[^>]*>([-\d.]+)</);
  return taxable && vat && payable ? { taxable, vat, payable } : null;
}

/** QR tag 4 (amount due) and tag 5 (VAT). */
export function qrTotals(qr: string): { totalWithVat: string; vat: string } | null {
  try {
    const t = readTlv(qr); const dec = new TextDecoder();
    return t[3] && t[4] ? { totalWithVat: dec.decode(t[3]), vat: dec.decode(t[4]) } : null;
  } catch { return null; }
}
