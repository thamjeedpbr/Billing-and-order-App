import { DOMParser, type Element } from "@xmldom/xmldom";
import Decimal from "decimal.js";

/**
 * The published PINT AE Billing 1.0.4 rules (docs.peppol.eu/poac/ae/pint-ae) that a file of ours can touch, written from
 * the rules' text and NOT from lib/uae/pint-ae.ts, so the two check each other. Returns the ids of the rules broken.
 * It is not OpenPeppol's own Schematron; a provider's test system runs that.
 */
const D = (v: string | null | undefined) => new Decimal(v || 0);
const kids = (e: Element | null, name?: string) => (e ? [...(e.childNodes as unknown as Iterable<Element>)].filter((n) => n.nodeType === 1 && (!name || n.nodeName === name)) : []);
const at = (e: Element | null, path: string): Element | null => path.split("/").reduce<Element | null>((x, n) => kids(x, n)[0] ?? null, e);
const val = (e: Element | null, path: string) => at(e, path)?.textContent ?? null;
const sum = (xs: Decimal[]) => xs.reduce((a, x) => a.plus(x), D("0"));

// UBL 2.1 order of the elements we write
const HEAD = ["CustomizationID", "ProfileID", "ProfileExecutionID", "ID", "UUID", "IssueDate", "DueDate", "InvoiceTypeCode", "CreditNoteTypeCode", "DocumentCurrencyCode", "TaxCurrencyCode",
  "DiscrepancyResponse", "BillingReference", "AdditionalDocumentReference", "AccountingSupplierParty", "AccountingCustomerParty", "BuyerCustomerParty", "Delivery", "PaymentMeans"];
const TAIL = ["TaxTotal", "LegalMonetaryTotal", "InvoiceLine", "CreditNoteLine"];
const ORDER: Record<string, string[]> = {
  Invoice: [...HEAD, "AllowanceCharge", "TaxExchangeRate", ...TAIL], CreditNote: [...HEAD, "TaxExchangeRate", "AllowanceCharge", ...TAIL],
  Party: ["EndpointID", "PartyIdentification", "PostalAddress", "PartyTaxScheme", "PartyLegalEntity"],
  PostalAddress: ["StreetName", "CityName", "PostalZone", "CountrySubentity", "Country"], Address: ["StreetName", "CityName", "PostalZone", "CountrySubentity", "Country"],
  InvoiceLine: ["ID", "InvoicedQuantity", "LineExtensionAmount", "Item", "Price", "ItemPriceExtension"], CreditNoteLine: ["ID", "CreditedQuantity", "LineExtensionAmount", "Item", "Price", "ItemPriceExtension"],
  Item: ["Description", "Name", "SellersItemIdentification", "StandardItemIdentification", "CommodityClassification", "ClassifiedTaxCategory"],
  CommodityClassification: ["NatureCode", "CommodityCode", "ItemClassificationCode"], Price: ["PriceAmount", "BaseQuantity", "AllowanceCharge"], ItemPriceExtension: ["Amount", "TaxTotal"],
  AllowanceCharge: ["ChargeIndicator", "AllowanceChargeReasonCode", "AllowanceChargeReason", "Amount", "BaseAmount", "TaxCategory"],
  TaxCategory: ["ID", "Percent", "TaxExemptionReasonCode", "TaxScheme"], ClassifiedTaxCategory: ["ID", "Percent", "TaxExemptionReasonCode", "TaxScheme"],
  LegalMonetaryTotal: ["LineExtensionAmount", "TaxExclusiveAmount", "TaxInclusiveAmount", "ChargeTotalAmount", "PayableRoundingAmount", "PayableAmount"],
};

export function brokenRules(xml: string): string[] {
  const root = new DOMParser().parseFromString(xml, "text/xml").documentElement as Element;
  const bad = new Set<string>(), must = (id: string, ok: unknown) => { if (!ok) bad.add(id); };
  const walk = (e: Element) => {
    const cs = kids(e), order = ORDER[e.nodeName.replace(/^c[ab]c:/, "")];
    if (order) {
      const pos = cs.map((c) => order.indexOf(c.nodeName.replace(/^c[ab]c:/, "")));
      must(`UBL order in ${e.nodeName}: ${cs.map((c) => c.nodeName).join(" ")}`, pos.every((p, i) => p >= 0 && (i === 0 || p >= pos[i - 1]!)));
    }
    must(`IBR-079 empty ${e.nodeName}`, cs.length || (e.textContent ?? "").trim());
    cs.forEach(walk);
  };
  walk(root);

  const credit = root.nodeName === "CreditNote", type = val(root, credit ? "cbc:CreditNoteTypeCode" : "cbc:InvoiceTypeCode"), outside = type === "480" || type === "81";
  const cur = val(root, "cbc:DocumentCurrencyCode"), flags = val(root, "cbc:ProfileExecutionID") ?? "";
  must("IBR-CL-01", (credit ? ["381", "81"] : ["380", "480"]).includes(type ?? ""));
  must("IBR-154", /^[01]{8}$/.test(flags));
  must("IBR-193", /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(val(root, "cbc:UUID") ?? ""));
  must("IBR-073", /^\d{4}-\d\d-\d\d$/.test(val(root, "cbc:IssueDate") ?? ""));

  // parties
  const seller = at(root, "cac:AccountingSupplierParty/cac:Party"), buyer = at(root, "cac:AccountingCustomerParty/cac:Party");
  const trn = (p: Element | null) => val(p, "cac:PartyTaxScheme/cbc:CompanyID");
  for (const [who, p] of [["seller", seller], ["buyer", buyer]] as const) {
    const country = val(p, "cac:PostalAddress/cac:Country/cbc:IdentificationCode"), region = val(p, "cac:PostalAddress/cbc:CountrySubentity");
    must(`IBR-143/144 ${who}`, val(p, "cac:PostalAddress/cbc:StreetName") && val(p, "cac:PostalAddress/cbc:CityName") && region);
    must(`IBR-CL-14 ${who}`, /^[A-Z]{2}$/.test(country ?? ""));
    if (country === "AE") must(`IBR-128 ${who}`, ["AUH", "DXB", "SHJ", "UAQ", "FUJ", "AJM", "RAK"].includes(region ?? ""));
    if (trn(p)) must(`IBR-132 ${who}`, /^1\d{12}03$/.test(trn(p)!));
    must(`IBR-080/081 ${who}`, at(p, "cbc:EndpointID")?.getAttribute("schemeID") === "0235");
    const id = at(p, "cac:PartyLegalEntity/cbc:CompanyID"), kind = id?.getAttribute("schemeAgencyID"), by = id?.getAttribute("schemeAgencyName");
    if (id) must(`IBR-173/183 ${who}`, ["TL", "EID", "PAS", "CD"].includes(kind ?? ""));
    if (kind === "TL") must(`IBR-101/172 ${who}`, by);
    if (kind === "PAS") must(`IBR-010/012 ${who}`, /^[A-Z]{2}$/.test(by ?? ""));
  }
  if (!outside) must("IBR-134", trn(seller));
  must("IBR-150", val(seller, "cac:PartyLegalEntity/cbc:CompanyID"));
  const end = val(buyer, "cbc:EndpointID") ?? "", exports = flags[7] === "1";
  if (!exports && !end.startsWith("1")) must("IBR-135", val(buyer, "cac:PartyIdentification/cbc:ID") || trn(buyer));
  if (outside || !/^[19]/.test(end)) must("IBR-136/149", val(buyer, "cac:PartyLegalEntity/cbc:CompanyID"));
  if (flags[0] === "1") must("IBR-007", val(root, "cac:BuyerCustomerParty/cac:Party/cac:PartyIdentification/cbc:ID"));
  if (exports) {
    const a = at(root, "cac:Delivery/cac:DeliveryLocation/cac:Address");
    must("IBR-152", val(a, "cbc:StreetName") && val(a, "cbc:CityName") && val(a, "cbc:CountrySubentity") && val(a, "cac:Country/cbc:IdentificationCode") !== "AE");
  }

  // credit note, payment
  if (type === "381") must("IBR-158/001", /^(DL8\.61\.1\.[A-E]|VD)$/.test(val(root, "cac:DiscrepancyResponse/cbc:ResponseCode") ?? ""));
  if (credit && val(root, "cac:DiscrepancyResponse/cbc:ResponseCode") !== "VD") must("IBR-055", val(root, "cac:BillingReference/cac:InvoiceDocumentReference/cbc:ID"));
  const total = at(root, "cac:LegalMonetaryTotal"), m = (n: string) => D(val(total, `cbc:${n}`));
  if (!credit) {
    if (m("PayableAmount").gt(0)) must("IBR-127", val(root, "cbc:DueDate"));
    const pay = val(root, "cac:PaymentMeans/cbc:PaymentMeansCode");
    must("IBR-191", ["1", "10", "20", "21", "30", "49", "54", "55", "68"].includes(pay ?? ""));
    if (pay === "30") must("IBR-192", val(root, "cac:PaymentMeans/cac:PayeeFinancialAccount/cbc:ID"));
  }

  // money
  type Part = { cat: string | null; pct: string | null; net: Decimal; code: string | null };
  const lineEls = kids(root, credit ? "cac:CreditNoteLine" : "cac:InvoiceLine");
  const part = (tc: Element | null, net: string | null): Part => ({ cat: val(tc, "cbc:ID"), pct: val(tc, "cbc:Percent"), net: D(net), code: val(tc, "cbc:TaxExemptionReasonCode") });
  const lines = lineEls.map((l) => part(at(l, "cac:Item/cac:ClassifiedTaxCategory"), val(l, "cbc:LineExtensionAmount")));
  const charges = kids(root, "cac:AllowanceCharge").map((c) => { must("IBR-082", val(c, "cbc:ChargeIndicator") === "true"); must("IBR-038", val(c, "cbc:AllowanceChargeReason")); return part(at(c, "cac:TaxCategory"), val(c, "cbc:Amount")); });
  must("IBR-016", lines.length);
  must("IBR-CO-10", m("LineExtensionAmount").eq(sum(lines.map((l) => l.net))));
  must("IBR-CO-12", m("ChargeTotalAmount").eq(sum(charges.map((c) => c.net))));
  must("IBR-CO-13", m("TaxExclusiveAmount").eq(m("LineExtensionAmount").plus(m("ChargeTotalAmount"))));
  const taxes = kids(root, "cac:TaxTotal"), subs = kids(taxes[0]!, "cac:TaxSubtotal"), tax = D(val(taxes[0]!, "cbc:TaxAmount"));
  must("IBR-CO-14", tax.eq(sum(subs.map((x) => D(val(x, "cbc:TaxAmount"))))));
  must("IBR-CO-15", m("TaxInclusiveAmount").eq(m("TaxExclusiveAmount").plus(tax)));
  must("IBR-CO-16", m("PayableAmount").eq(m("TaxInclusiveAmount").plus(m("PayableRoundingAmount"))));
  must("IBR-169", kids(root, "cac:AllowanceCharge").every((c) => val(c, "cbc:AllowanceChargeReasonCode")));
  const seen: string[] = [];
  for (const x of subs) {
    const g = part(at(x, "cac:TaxCategory"), val(x, "cbc:TaxableAmount")), t = D(val(x, "cbc:TaxAmount"));
    seen.push(`${g.cat}`);
    must(`taxable ${g.cat}`, g.net.eq(sum([...lines, ...charges].filter((p) => p.cat === g.cat).map((p) => p.net))));
    must(`tax ${g.cat}`, t.eq(g.cat === "S" ? g.net.times(D(g.pct)).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : 0));
    if (g.cat === "E" || g.cat === "O") must(`IBR-121/O-11`, g.pct == null); else must("IBR-119", g.pct != null);
    must("S-10", !(g.cat === "S" && g.code));
  }
  must("one breakdown per category", new Set(seen).size === seen.length && [...lines, ...charges].every((p) => seen.includes(`${p.cat}`)));
  for (const [where, ps] of [["line", lines], ["charge", charges]] as const) for (const p of ps) {
    must("IBR-139", ["S", "E", "O", "AE", "Z", "N"].includes(p.cat ?? ""));
    if (p.cat === "S") must("IBR-190", D(p.pct).eq(5));
    if (p.cat === "Z" || p.cat === "AE") must(`rate 0 ${p.cat}`, p.pct != null && D(p.pct).isZero());
    if (p.cat === "O") must("O-05/07", p.pct == null);
    if (p.cat === "E") { must("E-05/07", where === "line" ? p.pct == null : p.pct != null && D(p.pct).isZero()); must("IBR-167/169", /^DL8\.46\.[1-4]$/.test(p.code ?? "")); }
    if (p.cat === "N") { must("IBR-114", where === "line"); must("IBR-111", D(p.pct).gt(0)); }
  }
  if (flags[2] === "1") must("IBR-116", seen.every((c) => c === "N"));
  if (outside) must("IBR-122", [...lines, ...charges].every((p) => ["E", "O", "Z"].includes(p.cat ?? ""))); else must("IBR-151", !lines.every((l) => l.cat === "E" || l.cat === "O"));

  // lines
  const rate = cur === "AED" ? D("1") : D(val(root, "cac:TaxExchangeRate/cbc:CalculationRate"));
  lineEls.forEach((l, i) => {
    const p = lines[i]!, qty = at(l, credit ? "cbc:CreditedQuantity" : "cbc:InvoicedQuantity"), price = at(l, "cac:Price"), base = at(price, "cbc:BaseQuantity");
    must("IBR-125", val(l, "cac:Item/cbc:Description") && val(l, "cac:Item/cbc:Name"));
    must("IBR-126", D(base?.textContent).gt(0) && val(price, "cac:AllowanceCharge/cbc:BaseAmount") != null);
    must("IBR-088", base?.getAttribute("unitCode") === qty?.getAttribute("unitCode"));
    const net = D(val(price, "cbc:PriceAmount")), gross = D(val(price, "cac:AllowanceCharge/cbc:BaseAmount")), off = D(val(price, "cac:AllowanceCharge/cbc:Amount"));
    must("IBRP-004", net.eq(gross.minus(off)) && off.gte(0));
    must("IBR-027", net.gte(0));
    must("IBR-147", D(qty?.textContent).times(net).div(D(base?.textContent)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).eq(p.net));
    const ext = at(l, "cac:ItemPriceExtension"), vat = val(ext, "cac:TaxTotal/cbc:TaxAmount");
    must("IBR-104/194", val(ext, "cbc:Amount") != null && at(ext, "cbc:Amount")!.getAttribute("currencyID") === "AED");
    if (p.cat === "E") must("IBR-163", vat == null); else must("IBR-104 vat", vat != null);
    if (p.cat === "S") must("line VAT in AED", D(vat).eq(p.net.times(0.05).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)));
    if (p.cat === "AE" || p.cat === "Z") must("IBR-162/165", D(vat).isZero());
    const cc = at(l, "cac:Item/cac:CommodityClassification"), hs = at(cc, "cbc:ItemClassificationCode");
    if (val(cc, "cbc:CommodityCode") === "G") must("IBR-184", hs);
    if (hs) must("IBR-188", hs.getAttribute("listID") === "HS");
    if (p.cat === "AE") {
      must("IBR-006/166", /^DL8\.48\.(8\.[12]|3\.[123])$/.test(val(cc, "cbc:NatureCode") ?? ""));
      must("IBR-174", at(l, "cac:Item/cac:StandardItemIdentification/cbc:ID")?.getAttribute("schemeID") === "0160");
      must("IBR-103", trn(buyer));
    }
  });

  // another currency
  if (cur === "AED") must("IBR-077", !at(root, "cbc:TaxCurrencyCode"));
  else {
    must("IBR-140", val(root, "cbc:TaxCurrencyCode") === "AED");
    must("IBR-159/153/002", rate.gt(0) && rate.decimalPlaces() <= 6 && val(root, "cac:TaxExchangeRate/cbc:SourceCurrencyCode") === cur && val(root, "cac:TaxExchangeRate/cbc:TargetCurrencyCode") === "AED");
    must("IBR-175", taxes[1] && at(taxes[1], "cbc:TaxAmount")!.getAttribute("currencyID") === "AED" && val(root, "cac:AdditionalDocumentReference/cbc:DocumentTypeCode") === "aedtotal-incl-vat" && D(val(root, "cac:AdditionalDocumentReference/cbc:DocumentDescription")).gt(0));
  }
  return [...bad];
}
