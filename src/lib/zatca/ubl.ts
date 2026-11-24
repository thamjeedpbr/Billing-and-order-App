import Decimal from "decimal.js";

/**
 * ZATCA Phase 2 invoice XML (UBL 2.1, ZATCA XML Implementation Standard) — docs/modules/tax-and-invoice-templates.md
 * §ZATCA. One builder for the six kinds ZATCA knows: standard (B2B, cleared) and simplified (B2C, reported) tax
 * invoices, credit notes (381) and debit notes (383).
 *
 * The XML is written compact and already canonical (C14N 1.1: no declaration in the hashed part, namespace
 * declarations sorted, attributes in order, no self-closing tags, & < > escaped), with no whitespace between elements.
 * So the invoice hash is SHA-256 over exactly the string this returns, and inserting the UBLExtensions / QR / Signature
 * blocks afterwards (sign.ts) leaves the hashed content unchanged — ZATCA's transforms remove those three nodes and
 * nothing else is left behind.
 */
export type ZatcaKind = "standard" | "simplified";
export type ZatcaDocType = "invoice" | "credit" | "debit";
/** S standard rated · Z zero rated · E exempt · O out of scope */
export type VatCat = "S" | "Z" | "E" | "O";

export type ZatcaAddress = { street: string; building: string; district: string; city: string; postalZone: string; country?: string; additional?: string };
export type ZatcaParty = { name: string; vatNumber?: string | null; crn?: string | null; otherId?: { scheme: string; value: string } | null; address?: ZatcaAddress | null };

export type ZatcaLine = {
  name: string;
  quantity: Decimal.Value;
  /** UN/ECE rec 20 unit, e.g. PCE, KGM, LTR, H87. */
  unitCode?: string;
  /** Net unit price, VAT excluded, after discounts. */
  price: Decimal.Value;
  cat: VatCat;
  rate: Decimal.Value;
  /** VATEX code for Z / E / O lines. */
  exemptionCode?: string | null;
  exemptionReason?: string | null;
};

export type ZatcaInvoice = {
  kind: ZatcaKind;
  type: ZatcaDocType;
  /** The invoice number printed on it. */
  id: string;
  uuid: string;
  /** YYYY-MM-DD and HH:mm:ss, the seller's local time (Asia/Riyadh). */
  issueDate: string;
  issueTime: string;
  currency: string;
  icv: number;
  /** Previous invoice hash (base64) — the first invoice of an EGS unit uses FIRST_PIH. */
  pih: string;
  /** Credit / debit notes: the invoice they correct, and why. */
  billingRef?: { id: string; issueDate?: string | null } | null;
  reason?: string | null;
  seller: ZatcaParty & { vatNumber: string; address: ZatcaAddress };
  buyer?: ZatcaParty | null;
  /** Standard invoices: the supply date (KSA-5). */
  deliveryDate?: string | null;
  /** UNTDID 4461: 10 cash, 30 credit transfer, 42 bank account, 48 card, 1 other. */
  paymentCode?: string;
  lines: ZatcaLine[];
};

/** base64 of the hex SHA-256 of "0" — ZATCA's PIH for an EGS unit's first invoice. */
export const FIRST_PIH = "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==";

export const NS = {
  inv: "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
  cac: "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
  cbc: "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
  ext: "urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2",
};

/** Common VATEX reasons (ZATCA code list); a tax category can name its own code ("VAT 0% VATEX-SA-35"). */
export const VATEX: Record<string, string> = {
  "VATEX-SA-29": "Financial services mentioned in Article 29 of the VAT Regulations",
  "VATEX-SA-29-7": "Life insurance services mentioned in Article 29 of the VAT Regulations",
  "VATEX-SA-30": "Real estate transactions mentioned in Article 30 of the VAT Regulations",
  "VATEX-SA-32": "Export of goods",
  "VATEX-SA-33": "Export of services",
  "VATEX-SA-34-1": "The international transport of Goods",
  "VATEX-SA-34-2": "International transport of passengers",
  "VATEX-SA-34-3": "Services directly connected and incidental to a Supply of international passenger transport",
  "VATEX-SA-34-4": "Supply of a qualifying means of transport",
  "VATEX-SA-34-5": "Any services relating to Goods or passenger transportation, as defined in article twenty five of these Regulations",
  "VATEX-SA-35": "Medicines and medical equipment",
  "VATEX-SA-36": "Qualifying metals",
  "VATEX-SA-EDU": "Private education to citizen",
  "VATEX-SA-HEA": "Private healthcare to citizen",
  "VATEX-SA-MLTRY": "Supply of qualified military goods",
  "VATEX-SA-OOS": "Not subject to VAT",
};

/** Text content: & < > and CR, as C14N writes them. */
export const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r/g, "&#xD;");
/** Attribute values: & < " and tab / LF / CR, as C14N writes them. */
export const escAttr = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;").replace(/\t/g, "&#x9;").replace(/\n/g, "&#xA;").replace(/\r/g, "&#xD;");

type Attrs = Record<string, string | number | null | undefined>;
/** An element; children already XML. Attributes are written in the order given — keep them alphabetical. */
export function el(name: string, attrs: Attrs | null, ...children: Array<string | null | undefined | false>): string {
  const a = attrs ? Object.entries(attrs).filter(([, v]) => v != null).map(([k, v]) => ` ${k}="${escAttr(v)}"`).join("") : "";
  return `<${name}${a}>${children.filter((c) => c != null && c !== false).join("")}</${name}>`;
}
export const txt = (name: string, value: unknown, attrs: Attrs | null = null) => el(name, attrs, esc(value));

const m2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
const D = (v: Decimal.Value) => new Decimal(v);

export type ZatcaTotals = {
  lineExtension: Decimal; taxExclusive: Decimal; tax: Decimal; taxInclusive: Decimal; payable: Decimal;
  lines: Array<{ net: Decimal; tax: Decimal }>;
  subtotals: Array<{ cat: VatCat; rate: Decimal; taxable: Decimal; tax: Decimal; code?: string | null; reason?: string | null }>;
};

/** Amounts as ZATCA checks them: lines rounded to 2 places, VAT per category from its taxable total (BR-S-09). */
export function totals(inv: Pick<ZatcaInvoice, "lines">): ZatcaTotals {
  const lines = inv.lines.map((l) => {
    const net = D(l.quantity).times(l.price).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return { net, tax: net.times(l.rate).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) };
  });
  const groups = new Map<string, ZatcaTotals["subtotals"][number]>();
  inv.lines.forEach((l, i) => {
    const k = `${l.cat}|${D(l.rate).toFixed(2)}|${l.exemptionCode ?? ""}`;
    const g = groups.get(k) ?? { cat: l.cat, rate: D(l.rate), taxable: D(0), tax: D(0), code: l.exemptionCode, reason: l.exemptionReason };
    g.taxable = g.taxable.plus(lines[i]!.net); groups.set(k, g);
  });
  const subtotals = [...groups.values()].map((g) => ({ ...g, tax: g.taxable.times(g.rate).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) }));
  const lineExtension = lines.reduce((a, l) => a.plus(l.net), D(0));
  const tax = subtotals.reduce((a, g) => a.plus(g.tax), D(0));
  return { lineExtension, taxExclusive: lineExtension, tax, taxInclusive: lineExtension.plus(tax), payable: lineExtension.plus(tax), lines, subtotals };
}

const TYPE_CODE: Record<ZatcaDocType, string> = { invoice: "388", credit: "381", debit: "383" };

function address(a: ZatcaAddress) {
  return el("cac:PostalAddress", null,
    txt("cbc:StreetName", a.street),
    a.additional ? txt("cbc:AdditionalStreetName", a.additional) : null,
    txt("cbc:BuildingNumber", a.building),
    txt("cbc:CitySubdivisionName", a.district),
    txt("cbc:CityName", a.city),
    txt("cbc:PostalZone", a.postalZone),
    el("cac:Country", null, txt("cbc:IdentificationCode", a.country || "SA")));
}

function party(p: ZatcaParty, seller: boolean) {
  const id = seller ? (p.crn ? { scheme: "CRN", value: p.crn } : p.otherId) : p.otherId;
  return el("cac:Party", null,
    id ? el("cac:PartyIdentification", null, txt("cbc:ID", id.value, { schemeID: id.scheme })) : null,
    p.address ? address(p.address) : null,
    p.vatNumber ? el("cac:PartyTaxScheme", null, txt("cbc:CompanyID", p.vatNumber), el("cac:TaxScheme", null, txt("cbc:ID", "VAT"))) : null,
    p.name ? el("cac:PartyLegalEntity", null, txt("cbc:RegistrationName", p.name)) : null);
}

const amt = (name: string, v: Decimal, cur: string) => txt(name, m2(v), { currencyID: cur });

/**
 * The invoice without UBLExtensions, the QR reference and cac:Signature — the exact string the invoice hash is taken of.
 * `qrSlot` marks where sign.ts puts the QR reference and cac:Signature (right after the PIH reference).
 */
export const QR_SLOT = "<!--qr-->";
export const EXT_SLOT = "<!--ext-->";

export function invoiceXml(inv: ZatcaInvoice): string {
  const cur = inv.currency;
  const t = totals(inv);
  const name = `${inv.kind === "standard" ? "01" : "02"}00000`;
  const lines = inv.lines.map((l, i) => el("cac:InvoiceLine", null,
    txt("cbc:ID", i + 1),
    txt("cbc:InvoicedQuantity", D(l.quantity).toFixed(6), { unitCode: l.unitCode || "PCE" }),
    amt("cbc:LineExtensionAmount", t.lines[i]!.net, cur),
    el("cac:TaxTotal", null, amt("cbc:TaxAmount", t.lines[i]!.tax, cur), amt("cbc:RoundingAmount", t.lines[i]!.net.plus(t.lines[i]!.tax), cur)),
    el("cac:Item", null, txt("cbc:Name", l.name),
      el("cac:ClassifiedTaxCategory", null, txt("cbc:ID", l.cat), txt("cbc:Percent", D(l.rate).toFixed(2)), el("cac:TaxScheme", null, txt("cbc:ID", "VAT")))),
    el("cac:Price", null, txt("cbc:PriceAmount", D(l.price).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed(), { currencyID: cur }))));
  const subtotals = t.subtotals.map((g) => el("cac:TaxSubtotal", null,
    amt("cbc:TaxableAmount", g.taxable, cur), amt("cbc:TaxAmount", g.tax, cur),
    el("cac:TaxCategory", null,
      txt("cbc:ID", g.cat, { schemeAgencyID: "6", schemeID: "UN/ECE 5305" }),
      txt("cbc:Percent", g.rate.toFixed(2)),
      g.cat !== "S" && g.code ? txt("cbc:TaxExemptionReasonCode", g.code) : null,
      g.cat !== "S" && (g.reason || (g.code && VATEX[g.code])) ? txt("cbc:TaxExemptionReason", g.reason || VATEX[g.code!]) : null,
      el("cac:TaxScheme", null, txt("cbc:ID", "VAT", { schemeAgencyID: "6", schemeID: "UN/ECE 5153" })))));
  const ref = inv.billingRef ? `Invoice Number: ${inv.billingRef.id}${inv.billingRef.issueDate ? `; Invoice Issue Date: ${inv.billingRef.issueDate}` : ""}` : null;
  return el("Invoice", { xmlns: NS.inv, "xmlns:cac": NS.cac, "xmlns:cbc": NS.cbc, "xmlns:ext": NS.ext },
    EXT_SLOT,
    txt("cbc:ProfileID", "reporting:1.0"),
    txt("cbc:ID", inv.id),
    txt("cbc:UUID", inv.uuid),
    txt("cbc:IssueDate", inv.issueDate),
    txt("cbc:IssueTime", inv.issueTime),
    txt("cbc:InvoiceTypeCode", TYPE_CODE[inv.type], { name }),
    txt("cbc:DocumentCurrencyCode", cur),
    txt("cbc:TaxCurrencyCode", "SAR"),
    ref ? el("cac:BillingReference", null, el("cac:InvoiceDocumentReference", null, txt("cbc:ID", ref))) : null,
    el("cac:AdditionalDocumentReference", null, txt("cbc:ID", "ICV"), txt("cbc:UUID", inv.icv)),
    el("cac:AdditionalDocumentReference", null, txt("cbc:ID", "PIH"), el("cac:Attachment", null, txt("cbc:EmbeddedDocumentBinaryObject", inv.pih, { mimeCode: "text/plain" }))),
    QR_SLOT,
    el("cac:AccountingSupplierParty", null, party(inv.seller, true)),
    el("cac:AccountingCustomerParty", null, inv.buyer ? party(inv.buyer, false) : el("cac:Party", null)),
    inv.deliveryDate ? el("cac:Delivery", null, txt("cbc:ActualDeliveryDate", inv.deliveryDate)) : null,
    el("cac:PaymentMeans", null, txt("cbc:PaymentMeansCode", inv.paymentCode || "10"), inv.type !== "invoice" ? txt("cbc:InstructionNote", inv.reason || "Return of goods") : null),
    // the VAT total in the tax currency (SAR) on its own, then the breakdown (BR-KSA-EN16931-08)
    el("cac:TaxTotal", null, amt("cbc:TaxAmount", t.tax, "SAR")),
    el("cac:TaxTotal", null, amt("cbc:TaxAmount", t.tax, cur), ...subtotals),
    el("cac:LegalMonetaryTotal", null,
      amt("cbc:LineExtensionAmount", t.lineExtension, cur), amt("cbc:TaxExclusiveAmount", t.taxExclusive, cur), amt("cbc:TaxInclusiveAmount", t.taxInclusive, cur),
      amt("cbc:AllowanceTotalAmount", D(0), cur), amt("cbc:PrepaidAmount", D(0), cur), amt("cbc:PayableAmount", t.payable, cur)),
    ...lines);
}

/** The hashed form: the invoice with the slots empty. */
export const hashedForm = (xml: string) => xml.replace(EXT_SLOT, "").replace(QR_SLOT, "");
