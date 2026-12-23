import Decimal from "decimal.js";
import { el, txt } from "@/lib/zatca/ubl";
import { EMIRATES } from "./emirates";
import { uaeIdProblem, type AeLegalId } from "./legal-id";

export type { AeLegalId };

/**
 * UAE e-invoicing (Ministerial Decision 244/2025; docs/37): the PINT AE XML (Peppol UBL with the UAE's rules, version
 * 1.0.4) of a bill or credit note. The provider (ASP) checks it, delivers it over Peppol and reports it to the FTA —
 * the business signs nothing. Pure: tests/uae-pint-ae.test.ts checks it against the published rules.
 *   • 380 invoice / 381 credit note; 480 / 81 when nothing on it is a taxable supply (all exempt or out of scope).
 *   • Seller and buyer are found by their TIN, the first 10 digits of the 15-digit TRN, scheme 0235.
 *   • ProfileExecutionID is the UAE's 8 flags (free zone, deemed supply, margin scheme, summary, continuous supply,
 *     disclosed agent, e-commerce, exports); "00000000" for an ordinary invoice.
 *   • Tax categories: S standard (5 %), Z zero-rated, E exempt, O out of scope, AE reverse charge, N margin scheme.
 *   • Every line also carries its amount payable and VAT in AED; a bill in another currency its totals and rate too.
 * `pintAeProblems` says in plain words what a provider would refuse, before anything is sent.
 */
export const PINT_AE_CUSTOMIZATION = "urn:peppol:pint:billing-1@ae-1";
export const PINT_AE_PROFILE = "urn:peppol:bis:billing";
export const UAE_EAS = "0235";

export type AeCat = "S" | "Z" | "E" | "O" | "AE" | "N";
export type AeFlags = { freeZone?: boolean; deemedSupply?: boolean; marginScheme?: boolean; summary?: boolean; continuous?: boolean; disclosedAgent?: boolean; ecommerce?: boolean; exports?: boolean };
/** endpoint: the Peppol address (10 digits after 0235:) when it isn't the TRN's TIN — 9900000098 not VAT-registered, 9900000099 export */
export type AeParty = {
  name: string; trn?: string | null; endpoint?: string | null; street?: string | null; city?: string | null;
  /** In the UAE the emirate's code (AUH, DXB, …); abroad the state or region. */
  emirate?: string | null; postalZone?: string | null; country?: string; legalId?: AeLegalId | null;
};
export type AeLine = {
  name: string; quantity: Decimal.Value; unitCode: string;
  /** Net unit price, VAT excluded, after discounts. */
  price: Decimal.Value;
  /** The line's net amount (2 places) when the bill fixes it (zatca/fit.ts); else quantity × price. */
  net?: Decimal.Value | null;
  /** Unit price before discounts, VAT excluded; missing or lower than the price = no discount. */
  gross?: Decimal.Value | null;
  cat: AeCat; rate: Decimal.Value;
  /** E: the exemption's code (AE_EXEMPT) · AE: the goods' code (AE_RC_GOODS). */
  exemptCode?: string | null; goodsType?: string | null;
  sku?: string | null; gtin?: string | null; hsCode?: string | null;
};
export type AeCharge = { reason: string; /** UNCL 7161; none = ABK, miscellaneous */ reasonCode?: string | null; net: Decimal.Value; cat: AeCat; rate: Decimal.Value; exemptCode?: string | null };
export type PintAeInvoice = {
  type: "invoice" | "credit";
  id: string; uuid: string; issueDate: string; dueDate?: string | null;
  currency: string;
  /** AED per one unit of `currency` (not needed for AED). */
  aedRate?: Decimal.Value | null;
  billingRef?: { id: string; issueDate: string } | null;
  /** Credit notes: why (AE_CREDIT_REASON). */
  creditReason?: string | null;
  flags?: AeFlags;
  seller: AeParty; buyer: AeParty;
  lines: AeLine[]; charges?: AeCharge[];
  /** What the buyer pays (the bill's grand total); the difference to the sums is the rounding amount. */
  payable?: Decimal.Value | null;
  /** UNCL 4461, the UAE's subset: 1 not defined, 10 cash, 20 cheque, 30 credit transfer (needs `iban`), 54 card, 68 online. */
  paymentCode?: string; iban?: string | null;
};

const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const r2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const m2 = (d: Decimal) => r2(d).toFixed(2);
const amt = (name: string, v: Decimal, cur: string) => txt(name, m2(v), { currencyID: cur });
const sum = (xs: Decimal[]) => xs.reduce((a, x) => a.plus(x), D(0));
const digits = (v: string | null | undefined) => (v ?? "").replace(/\s|-/g, "");

/** A UAE TRN: 15 digits, starting 100. */
export const validTrn = (v: string | null | undefined) => /^100\d{12}$/.test(digits(v));
/** The TIN (Peppol endpoint): the TRN's first 10 digits. */
export const tinOf = (trn: string | null | undefined) => digits(trn).slice(0, 10);

/** VAT Executive Regulations, credit note reasons (BTAE-03). */
export const AE_CREDIT_REASON = { cancelled: "DL8.61.1.A", treatment: "DL8.61.1.B", price: "DL8.61.1.C", returned: "DL8.61.1.D", error: "DL8.61.1.E", volume: "VD" } as const;
const pickCode = (list: Array<[RegExp, string]>, name: string | null | undefined) => list.find(([re]) => re.test(name ?? ""))?.[1] ?? null;
/** The exempt supply (IBT-186), read from the tax category's name: "Exempt - residential", "Exempt financial services"… */
export const exemptCodeOf = (name: string | null | undefined) => pickCode([[/financ|insur/i, "DL8.46.1"], [/resident/i, "DL8.46.2"], [/bare|land/i, "DL8.46.3"], [/transport|passenger/i, "DL8.46.4"]], name);
/** The goods under domestic reverse charge (BTAE-09), read from the tax category's name. */
export const rcGoodsOf = (name: string | null | undefined) => pickCode([[/electronic|device|phone/i, "DL8.48.8.2"], [/gold|diamond|precious|jewel/i, "DL8.48.8.1"], [/hydrocarbon/i, "DL8.48.3.3"], [/\bgas\b/i, "DL8.48.3.2"], [/\boil\b|crude/i, "DL8.48.3.1"]], name);
/** A barcode that is a real GTIN (8, 12, 13 or 14 digits with a right check digit). */
export function gtinOf(barcode: string | null | undefined): string | null {
  const b = (barcode ?? "").trim();
  if (!/^(\d{8}|\d{12,14})$/.test(b)) return null;
  const total = [...b].reverse().reduce((a, c, i) => a + Number(c) * (i % 2 ? 3 : 1), 0);
  return total % 10 === 0 ? b : null;
}

export function profileExecutionId(f: AeFlags = {}) {
  return [f.freeZone, f.deemedSupply, f.marginScheme, f.summary, f.continuous, f.disclosedAgent, f.ecommerce, f.exports].map((x) => (x ? "1" : "0")).join("");
}

/** The rate a category is written with: S and N their own, the others none. */
const rateOf = (cat: AeCat, rate: Decimal.Value) => (cat === "S" || cat === "N" ? D(rate) : D(0));
/** VAT that is added to the invoice: only standard-rated supplies (margin-scheme VAT is never shown). */
const vatOf = (cat: AeCat, rate: Decimal.Value, net: Decimal) => (cat === "S" ? r2(net.times(rate).div(100)) : D(0));

/** Amounts as the rules check them: lines at 2 places, VAT per category from its taxable total. */
export function pintAeTotals(inv: Pick<PintAeInvoice, "lines" | "charges" | "payable">) {
  const lines = inv.lines.map((l) => { const net = r2(l.net != null ? D(l.net) : D(l.quantity).times(l.price)); return { ...l, net, vat: vatOf(l.cat, l.rate, net) }; });
  const charges = (inv.charges ?? []).map((c) => ({ ...c, net: r2(D(c.net)) })).filter((c) => c.net.gt(0));
  const groups = new Map<string, { cat: AeCat; rate: Decimal; net: Decimal }>();
  for (const x of [...lines, ...charges]) {
    const rate = rateOf(x.cat, x.rate), k = `${x.cat}|${rate.toFixed(4)}`;
    const g = groups.get(k) ?? { cat: x.cat, rate, net: D(0) };
    g.net = g.net.plus(x.net); groups.set(k, g);
  }
  const subs = [...groups.values()].map((g) => ({ ...g, tax: vatOf(g.cat, g.rate, g.net) }));
  const lineNet = sum(lines.map((l) => l.net)), chargeNet = sum(charges.map((c) => c.net));
  const net = lineNet.plus(chargeNet), tax = sum(subs.map((g) => g.tax)), gross = net.plus(tax);
  const payable = inv.payable != null ? r2(D(inv.payable)) : gross;
  return { lines, charges, subs, lineNet, chargeNet, net, tax, gross, payable, rounding: payable.minus(gross) };
}

/** Nothing on the bill is a taxable supply: a commercial invoice (480) or its credit note (81), not a tax invoice (IBR-151-AE). */
export const outsideVat = (inv: Pick<PintAeInvoice, "lines" | "charges">) => [...inv.lines, ...(inv.charges ?? [])].every((x) => x.cat === "E" || x.cat === "O");

const scheme = el("cac:TaxScheme", null, txt("cbc:ID", "VAT"));

function party(p: AeParty, tag: "cac:AccountingSupplierParty" | "cac:AccountingCustomerParty") {
  const trn = digits(p.trn), buyer = tag === "cac:AccountingCustomerParty", id = p.legalId?.id ? p.legalId : null;
  return el(tag, null, el("cac:Party", null,
    p.endpoint || trn ? txt("cbc:EndpointID", p.endpoint || tinOf(trn), { schemeID: UAE_EAS }) : null,
    // a buyer without a TRN is named by its own number (IBR-135-AE)
    buyer && !trn && id ? el("cac:PartyIdentification", null, txt("cbc:ID", id.id)) : null,
    el("cac:PostalAddress", null,
      p.street ? txt("cbc:StreetName", p.street) : null, p.city ? txt("cbc:CityName", p.city) : null,
      p.postalZone ? txt("cbc:PostalZone", p.postalZone) : null, p.emirate ? txt("cbc:CountrySubentity", p.emirate) : null,
      el("cac:Country", null, txt("cbc:IdentificationCode", p.country || "AE"))),
    trn ? el("cac:PartyTaxScheme", null, txt("cbc:CompanyID", trn), scheme) : null,
    el("cac:PartyLegalEntity", null, txt("cbc:RegistrationName", p.name),
      id ? txt("cbc:CompanyID", id.id, { schemeAgencyID: id.type, schemeAgencyName: id.authority || null }) : null)));
}

/**
 * `where` decides what the rules want beside the code: a line or a charge gives an exempt supply's reason, only the
 * breakdown and lines leave its rate out (E-05, IBR-121) while a charge writes 0 (E-07); out of scope never has a rate.
 */
function taxCategory(where: "line" | "charge" | "total", cat: AeCat, rate: Decimal.Value, exemptCode?: string | null) {
  const pct = cat === "O" || (cat === "E" && where !== "charge") ? null : m2(rateOf(cat, rate));
  return el(where === "line" ? "cac:ClassifiedTaxCategory" : "cac:TaxCategory", null,
    txt("cbc:ID", cat), pct != null ? txt("cbc:Percent", pct) : null,
    cat === "E" && where !== "total" && exemptCode ? txt("cbc:TaxExemptionReasonCode", exemptCode) : null, scheme);
}

/** The unit price that gives back the line's net: the bill's own when it does, else net ÷ quantity. */
function unitPrice(l: { quantity: Decimal.Value; price: Decimal.Value; net: Decimal }) {
  const q = D(l.quantity), own = D(l.price).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
  if (q.isZero() || own.times(q).eq(l.net)) return own;
  return l.net.div(q).toDecimalPlaces(10, Decimal.ROUND_HALF_UP);
}

/** The PINT AE XML (UTF-8, with declaration) of an invoice or credit note. */
export function pintAeXml(inv: PintAeInvoice): string {
  const cur = inv.currency, credit = inv.type === "credit";
  const t = pintAeTotals(inv), outside = outsideVat(inv);
  const foreign = cur !== "AED", rate = foreign ? D(inv.aedRate).toDecimalPlaces(6) : D(1);
  const aed = (name: string, v: Decimal) => amt(name, v.times(rate), "AED");
  const code = credit ? (outside ? "81" : "381") : outside ? "480" : "380";
  const root = credit ? "CreditNote" : "Invoice";
  const exchange = foreign ? el("cac:TaxExchangeRate", null, txt("cbc:SourceCurrencyCode", cur), txt("cbc:TargetCurrencyCode", "AED"), txt("cbc:CalculationRate", rate.toFixed())) : null;
  const charges = t.charges.map((c) => el("cac:AllowanceCharge", null, txt("cbc:ChargeIndicator", "true"),
    // always a code — an exempt charge is refused without one (IBR-169-AE); ABK = miscellaneous
    txt("cbc:AllowanceChargeReasonCode", c.reasonCode || "ABK"), txt("cbc:AllowanceChargeReason", c.reason || "Other charges"),
    amt("cbc:Amount", c.net, cur), taxCategory("charge", c.cat, c.rate, c.exemptCode)));
  const b = inv.buyer, iban = (inv.iban ?? "").replace(/\s/g, "");
  const body = [
    txt("cbc:CustomizationID", PINT_AE_CUSTOMIZATION), txt("cbc:ProfileID", PINT_AE_PROFILE),
    // the margin-scheme flag allows no other category on the bill, not even on a shipping charge (IBR-116-AE)
    txt("cbc:ProfileExecutionID", profileExecutionId({ ...inv.flags, marginScheme: !!inv.flags?.marginScheme && t.subs.every((g) => g.cat === "N") })),
    txt("cbc:ID", inv.id), txt("cbc:UUID", inv.uuid), txt("cbc:IssueDate", inv.issueDate),
    // payment due date is always there; a bill paid on the spot is due the day it is made
    !credit ? txt("cbc:DueDate", inv.dueDate || inv.issueDate) : null,
    txt(credit ? "cbc:CreditNoteTypeCode" : "cbc:InvoiceTypeCode", code),
    txt("cbc:DocumentCurrencyCode", cur), foreign ? txt("cbc:TaxCurrencyCode", "AED") : null,
    credit && inv.creditReason ? el("cac:DiscrepancyResponse", null, txt("cbc:ResponseCode", inv.creditReason)) : null,
    inv.billingRef ? el("cac:BillingReference", null, el("cac:InvoiceDocumentReference", null, txt("cbc:ID", inv.billingRef.id), txt("cbc:IssueDate", inv.billingRef.issueDate))) : null,
    foreign ? el("cac:AdditionalDocumentReference", null, txt("cbc:ID", "AED"), txt("cbc:DocumentTypeCode", "aedtotal-incl-vat"), txt("cbc:DocumentDescription", m2(t.gross.times(rate)))) : null,
    party(inv.seller, "cac:AccountingSupplierParty"), party(b, "cac:AccountingCustomerParty"),
    // free zone: who benefits from the supply — the buyer's TRN (IBR-007-AE)
    inv.flags?.freeZone && b.trn ? el("cac:BuyerCustomerParty", null, el("cac:Party", null, el("cac:PartyIdentification", null, txt("cbc:ID", digits(b.trn))))) : null,
    // an export says where it went (IBR-152-AE)
    inv.flags?.exports ? el("cac:Delivery", null, el("cac:DeliveryLocation", null, el("cac:Address", null,
      b.street ? txt("cbc:StreetName", b.street) : null, b.city ? txt("cbc:CityName", b.city) : null, b.postalZone ? txt("cbc:PostalZone", b.postalZone) : null,
      b.emirate ? txt("cbc:CountrySubentity", b.emirate) : null, el("cac:Country", null, txt("cbc:IdentificationCode", b.country || "AE"))))) : null,
    !credit ? el("cac:PaymentMeans", null, txt("cbc:PaymentMeansCode", inv.paymentCode ?? "1"), inv.paymentCode === "30" && iban ? el("cac:PayeeFinancialAccount", null, txt("cbc:ID", iban)) : null) : null,
    // UBL puts the exchange rate after the charges on an invoice and before them on a credit note
    ...(credit ? [exchange, ...charges] : [...charges, exchange]),
    el("cac:TaxTotal", null, amt("cbc:TaxAmount", t.tax, cur),
      ...t.subs.map((g) => el("cac:TaxSubtotal", null, amt("cbc:TaxableAmount", g.net, cur), amt("cbc:TaxAmount", g.tax, cur), taxCategory("total", g.cat, g.rate)))),
    foreign ? el("cac:TaxTotal", null, aed("cbc:TaxAmount", t.tax)) : null,
    el("cac:LegalMonetaryTotal", null, amt("cbc:LineExtensionAmount", t.lineNet, cur), amt("cbc:TaxExclusiveAmount", t.net, cur), amt("cbc:TaxInclusiveAmount", t.gross, cur),
      t.charges.length ? amt("cbc:ChargeTotalAmount", t.chargeNet, cur) : null,
      t.rounding.isZero() ? null : amt("cbc:PayableRoundingAmount", t.rounding, cur), amt("cbc:PayableAmount", t.payable, cur)),
    ...t.lines.map((l, i) => {
      const price = unitPrice(l), before = l.gross != null ? D(l.gross).toDecimalPlaces(4, Decimal.ROUND_HALF_UP) : price;
      // a hair above the price is only rounding, not a discount
      const gross = before.minus(price).gt(0.0001) ? before : price;
      const plain = (name: string, v: Decimal) => txt(name, v.toFixed(), { currencyID: cur });
      return el(credit ? "cac:CreditNoteLine" : "cac:InvoiceLine", null,
        txt("cbc:ID", i + 1), txt(credit ? "cbc:CreditedQuantity" : "cbc:InvoicedQuantity", D(l.quantity).toFixed(), { unitCode: l.unitCode }),
        amt("cbc:LineExtensionAmount", l.net, cur),
        el("cac:Item", null, txt("cbc:Description", l.name), txt("cbc:Name", l.name),
          l.sku ? el("cac:SellersItemIdentification", null, txt("cbc:ID", l.sku)) : null,
          l.gtin ? el("cac:StandardItemIdentification", null, txt("cbc:ID", l.gtin, { schemeID: "0160" })) : null,
          // the item type is written only with its code: "goods" without an HS code is refused (IBR-184-AE), no type is not
          l.hsCode || (l.cat === "AE" && l.goodsType) ? el("cac:CommodityClassification", null,
            l.cat === "AE" && l.goodsType ? txt("cbc:NatureCode", l.goodsType) : null,
            l.hsCode ? txt("cbc:CommodityCode", "G") : null, l.hsCode ? txt("cbc:ItemClassificationCode", l.hsCode, { listID: "HS" }) : null) : null,
          taxCategory("line", l.cat, l.rate, l.exemptCode)),
        el("cac:Price", null, plain("cbc:PriceAmount", price), txt("cbc:BaseQuantity", "1", { unitCode: l.unitCode }),
          el("cac:AllowanceCharge", null, txt("cbc:ChargeIndicator", "false"), plain("cbc:Amount", gross.minus(price)), plain("cbc:BaseAmount", gross))),
        el("cac:ItemPriceExtension", null, aed("cbc:Amount", l.net.plus(l.vat)),
          // an exempt line has no VAT amount at all (IBR-163-AE)
          l.cat === "E" ? null : el("cac:TaxTotal", null, aed("cbc:TaxAmount", l.vat))));
    }),
  ];
  const attrs = { xmlns: `urn:oasis:names:specification:ubl:schema:xsd:${root}-2`, "xmlns:cac": "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2", "xmlns:cbc": "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" };
  return `<?xml version="1.0" encoding="UTF-8"?>\n${el(root, attrs, ...body)}`;
}

/** What a provider would refuse in this bill, in words that say where to fix it. Empty = ready to send. */
export function pintAeProblems(inv: PintAeInvoice): string[] {
  const out: string[] = [];
  const { seller, buyer } = inv, exports = !!inv.flags?.exports, t = pintAeTotals(inv);
  const trnOk = (v: string | null | undefined) => /^1\d{12}03$/.test(digits(v));
  const idProblem = (id: AeLegalId | null | undefined) => (id?.id ? uaeIdProblem(id)?.message ?? null : null);
  const codes = EMIRATES.map((e) => e.code);

  if (!trnOk(seller.trn)) out.push("Your TRN: 15 digits starting with 1 and ending with 03 (Settings › Business)");
  if (!seller.legalId?.id) out.push("Your trade licence number (Settings › UAE VAT & e-invoicing)");
  else if (idProblem(seller.legalId)) out.push(`Your business ID: ${idProblem(seller.legalId)} (Settings › UAE VAT & e-invoicing)`);
  const shop = [!seller.street && "address", !seller.city && "city", !codes.includes(seller.emirate ?? "") && "emirate"].filter(Boolean);
  if (shop.length) out.push(`The shop's ${shop.join(", ")} (Settings › Locations)`);

  if (buyer.trn && !trnOk(buyer.trn)) out.push("The customer's TRN: 15 digits starting with 1 and ending with 03");
  const addr = [!buyer.street && "address", !buyer.city && "city", exports ? !buyer.emirate && "state or region" : !codes.includes(buyer.emirate ?? "") && "emirate",
    exports && (!/^[A-Z]{2}$/.test(buyer.country ?? "") || buyer.country === "AE") && "country"].filter(Boolean);
  if (addr.length) out.push(`The customer's ${addr.join(", ")}`);
  if (idProblem(buyer.legalId)) out.push(`The customer's business ID: ${idProblem(buyer.legalId)}`);
  if (!buyer.legalId?.id && ((!buyer.trn && !exports) || outsideVat(inv))) out.push("The customer's trade licence or other ID number");
  if (inv.flags?.freeZone && !buyer.trn) out.push("The customer's TRN (you are in a free zone, so the file must name who receives the goods)");

  if (inv.currency !== "AED" && !D(inv.aedRate).gt(0)) out.push(`The rate from ${inv.currency} to AED (Settings › UAE VAT & e-invoicing)`);
  if (inv.type === "credit" && !inv.billingRef) out.push("The bill this credit note belongs to");
  if (inv.type === "credit" && !inv.creditReason) out.push("The reason for the credit note");
  if (!inv.lines.length) out.push("At least one item");
  if (t.rounding.abs().gt(1)) out.push(`The items add up to ${m2(t.gross)} but the bill says ${m2(t.payable)}`);
  for (const l of t.lines) {
    if ((l.cat === "S" || l.cat === "N") && !D(l.rate).eq(5)) out.push(`${l.name}: VAT must be 5% (it is ${D(l.rate).toFixed()}%)`);
    if (l.cat === "E" && !l.exemptCode) out.push(`${l.name}: which exempt supply it is — name the tax category "Exempt - financial services", "- residential", "- bare land" or "- passenger transport" (Settings › Taxes)`);
    if (l.cat === "AE") {
      if (!l.goodsType) out.push(`${l.name}: what kind of reverse charge goods — name the tax category "Reverse charge - electronic devices", "- gold and diamonds", "- oil", "- gas" or "- hydrocarbons" (Settings › Taxes)`);
      if (!l.gtin) out.push(`${l.name}: its GTIN barcode (needed for reverse charge)`);
      if (!buyer.trn) out.push(`${l.name}: the customer's TRN (needed for reverse charge)`);
    }
  }
  return [...new Set(out)];
}
