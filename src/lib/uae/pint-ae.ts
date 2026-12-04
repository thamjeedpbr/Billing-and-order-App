import Decimal from "decimal.js";
import { el, txt } from "@/lib/zatca/ubl";

/**
 * UAE e-invoicing (Ministerial Decision 244/2025; docs/modules/tax-and-invoice-templates.md §UAE): B2B and B2G
 * invoices go as PINT AE (the Peppol UBL invoice with the UAE's rules) through an Accredited Service Provider (ASP).
 * This builds that XML from a bill; the ASP validates, signs and sends it. Pure: tests/uae-vat.test.ts.
 *   • Seller and buyer are identified by their TIN, the first 10 digits of the 15-digit TRN, scheme 0235.
 *   • ProfileExecutionID is the UAE's 8 flags (free zone, deemed supply, margin scheme, summary, continuous supply,
 *     disclosed agent, e-commerce, exports); "00000000" for an ordinary invoice.
 *   • Tax categories: S standard (5 %), Z zero-rated, E exempt, O out of scope, AE reverse charge.
 *   • A bill in another currency also carries its VAT in AED (TaxCurrencyCode AED) and the AED total.
 * CUSTOMIZATION / PROFILE are the identifiers as published for PINT AE at the time of writing — check them with the ASP.
 */
export const PINT_AE_CUSTOMIZATION = "urn:peppol:pint:billing-1@ae-1";
export const PINT_AE_PROFILE = "urn:peppol:bis:billing";
export const UAE_EAS = "0235";

export type AeCat = "S" | "Z" | "E" | "O" | "AE";
export type AeFlags = { freeZone?: boolean; deemedSupply?: boolean; marginScheme?: boolean; summary?: boolean; continuous?: boolean; disclosedAgent?: boolean; ecommerce?: boolean; exports?: boolean };
/** endpoint: the Peppol address (10 digits after 0235:) when it isn't the TRN's TIN — 9900000098 not VAT-registered, 9900000099 export */
export type AeParty = { name: string; trn?: string | null; endpoint?: string | null; street?: string | null; city?: string | null; emirate?: string | null; postalZone?: string | null; country?: string };
export type AeLine = { name: string; quantity: Decimal.Value; unitCode: string; price: Decimal.Value; cat: AeCat; rate: Decimal.Value };
export type PintAeInvoice = {
  type: "invoice" | "credit";
  id: string; issueDate: string; dueDate?: string | null;
  currency: string;
  /** AED per one unit of `currency` (1 for AED). */
  aedRate?: Decimal.Value;
  billingRef?: { id: string; issueDate: string } | null;
  flags?: AeFlags;
  seller: AeParty; buyer: AeParty;
  lines: AeLine[];
  paymentCode?: string;
};

const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const m2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
const amt = (name: string, v: Decimal, cur: string) => txt(name, m2(v), { currencyID: cur });

/** A UAE TRN: 15 digits, starting 100. */
export const validTrn = (v: string | null | undefined) => /^100\d{12}$/.test((v ?? "").replace(/\s|-/g, ""));
/** The TIN (Peppol endpoint): the TRN's first 10 digits. */
export const tinOf = (trn: string | null | undefined) => (trn ?? "").replace(/\s|-/g, "").slice(0, 10);

export function profileExecutionId(f: AeFlags = {}) {
  return [f.freeZone, f.deemedSupply, f.marginScheme, f.summary, f.continuous, f.disclosedAgent, f.ecommerce, f.exports].map((x) => (x ? "1" : "0")).join("");
}

const REASON: Partial<Record<AeCat, string>> = { E: "Exempt supply", O: "Out of scope of VAT", AE: "Reverse charge — the buyer accounts for the VAT" };

export function pintAeTotals(inv: Pick<PintAeInvoice, "lines">) {
  const lines = inv.lines.map((l) => ({ ...l, net: D(l.quantity).times(l.price).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) }));
  const groups = new Map<string, { cat: AeCat; rate: Decimal; net: Decimal }>();
  for (const l of lines) {
    const rate = l.cat === "S" ? D(l.rate) : D(0);
    const k = `${l.cat}|${rate.toFixed(4)}`;
    const g = groups.get(k) ?? { cat: l.cat, rate, net: D(0) };
    g.net = g.net.plus(l.net); groups.set(k, g);
  }
  const subs = [...groups.values()].map((g) => ({ ...g, tax: g.net.times(g.rate).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) }));
  const net = subs.reduce((a, g) => a.plus(g.net), D(0)), tax = subs.reduce((a, g) => a.plus(g.tax), D(0));
  return { lines, subs, net, tax, gross: net.plus(tax) };
}

function party(p: AeParty, tag: "cac:AccountingSupplierParty" | "cac:AccountingCustomerParty") {
  const trn = (p.trn ?? "").replace(/\s|-/g, "");
  return el(tag, null, el("cac:Party", null,
    p.endpoint || trn ? txt("cbc:EndpointID", p.endpoint || tinOf(trn), { schemeID: UAE_EAS }) : null,
    el("cac:PostalAddress", null,
      p.street ? txt("cbc:StreetName", p.street) : null, p.city ? txt("cbc:CityName", p.city) : null,
      p.postalZone ? txt("cbc:PostalZone", p.postalZone) : null, p.emirate ? txt("cbc:CountrySubentity", p.emirate) : null,
      el("cac:Country", null, txt("cbc:IdentificationCode", p.country ?? "AE"))),
    trn ? el("cac:PartyTaxScheme", null, txt("cbc:CompanyID", trn), el("cac:TaxScheme", null, txt("cbc:ID", "VAT"))) : null,
    el("cac:PartyLegalEntity", null, txt("cbc:RegistrationName", p.name), trn ? txt("cbc:CompanyID", tinOf(trn), { schemeAgencyID: "TL", schemeAgencyName: "Trade License" }) : null)));
}

const taxCategory = (tag: string, cat: AeCat, rate: Decimal, withReason: boolean) => el(tag, null,
  txt("cbc:ID", cat), txt("cbc:Percent", rate.toDecimalPlaces(2).toFixed(2)),
  withReason && REASON[cat] ? txt("cbc:TaxExemptionReason", REASON[cat]) : null,
  el("cac:TaxScheme", null, txt("cbc:ID", "VAT")));

/** The PINT AE XML (UTF-8, with declaration) of an invoice or credit note. */
export function pintAeXml(inv: PintAeInvoice): string {
  const cur = inv.currency, credit = inv.type === "credit";
  const t = pintAeTotals(inv);
  const aed = cur !== "AED" ? D(inv.aedRate ?? 1) : null;
  const root = credit ? "CreditNote" : "Invoice";
  const ns = credit ? "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2" : "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2";
  const body = [
    txt("cbc:CustomizationID", PINT_AE_CUSTOMIZATION), txt("cbc:ProfileID", PINT_AE_PROFILE),
    txt("cbc:ProfileExecutionID", profileExecutionId(inv.flags)),
    txt("cbc:ID", inv.id), txt("cbc:IssueDate", inv.issueDate),
    !credit && inv.dueDate ? txt("cbc:DueDate", inv.dueDate) : null,
    txt(credit ? "cbc:CreditNoteTypeCode" : "cbc:InvoiceTypeCode", credit ? "381" : "380"),
    txt("cbc:DocumentCurrencyCode", cur), aed ? txt("cbc:TaxCurrencyCode", "AED") : null,
    inv.billingRef ? el("cac:BillingReference", null, el("cac:InvoiceDocumentReference", null, txt("cbc:ID", inv.billingRef.id), txt("cbc:IssueDate", inv.billingRef.issueDate))) : null,
    aed ? el("cac:AdditionalDocumentReference", null, txt("cbc:ID", "aedtotal-incl-vat"), txt("cbc:DocumentDescription", m2(t.gross.times(aed)))) : null,
    party(inv.seller, "cac:AccountingSupplierParty"), party(inv.buyer, "cac:AccountingCustomerParty"),
    el("cac:PaymentMeans", null, txt("cbc:PaymentMeansCode", inv.paymentCode ?? "10")),
    el("cac:TaxTotal", null, amt("cbc:TaxAmount", t.tax, cur),
      ...t.subs.map((g) => el("cac:TaxSubtotal", null, amt("cbc:TaxableAmount", g.net, cur), amt("cbc:TaxAmount", g.tax, cur), taxCategory("cac:TaxCategory", g.cat, g.rate, true)))),
    aed ? el("cac:TaxTotal", null, amt("cbc:TaxAmount", t.tax.times(aed), "AED")) : null,
    el("cac:LegalMonetaryTotal", null, amt("cbc:LineExtensionAmount", t.net, cur), amt("cbc:TaxExclusiveAmount", t.net, cur), amt("cbc:TaxInclusiveAmount", t.gross, cur), amt("cbc:PayableAmount", t.gross, cur)),
    ...t.lines.map((l, i) => el(credit ? "cac:CreditNoteLine" : "cac:InvoiceLine", null,
      txt("cbc:ID", i + 1), txt(credit ? "cbc:CreditedQuantity" : "cbc:InvoicedQuantity", D(l.quantity).toDecimalPlaces(4).toString(), { unitCode: l.unitCode }),
      amt("cbc:LineExtensionAmount", l.net, cur),
      el("cac:Item", null, txt("cbc:Name", l.name), taxCategory("cac:ClassifiedTaxCategory", l.cat, l.cat === "S" ? D(l.rate) : D(0), false)),
      el("cac:Price", null, amt("cbc:PriceAmount", D(l.price).toDecimalPlaces(4, Decimal.ROUND_HALF_UP), cur)))),
  ];
  const attrs = { xmlns: ns, "xmlns:cac": "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2", "xmlns:cbc": "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" };
  return `<?xml version="1.0" encoding="UTF-8"?>\n${el(root, attrs, ...body)}`;
}
