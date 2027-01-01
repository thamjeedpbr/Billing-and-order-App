/**
 * A credit / debit note is the same kind of invoice as the bill it corrects (docs/36 C10): a B2B (standard) bill is
 * corrected with a standard note to the same buyer, a B2C (simplified) bill with a simplified note — whatever the
 * customer's record says when the note is made. What the bill was signed with is read back from its signed XML.
 */
import type { ZatcaKind } from "./ubl";

export type SignedFacts = { kind: ZatcaKind; export: boolean; vat: string | null; otherId: { scheme: string; value: string } | null };

const unescape = (v: string) => v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** Kind, export flag and buyer IDs of a signed invoice (our own XML or ZATCA's cleared copy); null when it can't be read. */
export function signedFacts(xml: string | null | undefined): SignedFacts | null {
  if (!xml) return null;
  const name = /<cbc:InvoiceTypeCode[^>]*\sname="(\d{7})"/.exec(xml)?.[1];
  if (!name) return null;
  const kind: ZatcaKind = name.startsWith("01") ? "standard" : "simplified";
  const buyer = /<cac:AccountingCustomerParty>([\s\S]*?)<\/cac:AccountingCustomerParty>/.exec(xml)?.[1] ?? "";
  const vat = /<cac:PartyTaxScheme>\s*<cbc:CompanyID>([^<]+)<\/cbc:CompanyID>/.exec(buyer)?.[1];
  const id = /<cac:PartyIdentification>\s*<cbc:ID schemeID="([^"]+)">([^<]+)<\/cbc:ID>/.exec(buyer);
  return {
    kind, export: kind === "standard" && name[4] === "1",
    vat: vat ? unescape(vat).trim() : null,
    otherId: id ? { scheme: unescape(id[1]!), value: unescape(id[2]!).trim() } : null,
  };
}

type Who = { kind: ZatcaKind; export: boolean; vat: string | null; otherId: { scheme: string; value: string } | null };

/**
 * Who a note is to: the original bill's kind and buyer IDs when the bill was signed (`parent`), else what the customer's
 * record gives today (`now`). `blocked` says why the note can't be signed as its bill was (a unit that issues B2C only).
 */
export function noteWho(now: Who, parent: SignedFacts | null, unitTypes = "1100"): Who & { blocked: string | null } {
  if (!parent) return { ...now, blocked: null };
  if (parent.kind === "simplified") return { kind: "simplified", export: false, vat: now.vat, otherId: now.otherId, blocked: unitTypes[1] === "1" ? null : "the bill was a B2C (simplified) invoice, and this shop's ZATCA device issues B2B only" };
  return {
    kind: "standard", export: parent.export, vat: parent.vat ?? null, otherId: parent.otherId ?? (parent.vat ? null : now.otherId),
    blocked: unitTypes[0] === "1" ? null : "the bill was a B2B (standard) invoice, and this shop's ZATCA device issues B2C only",
  };
}
