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
export type ZatcaDocType = "invoice" | "credit" | "debit" | "advance";
/** S standard rated · Z zero rated · E exempt · O out of scope */
export type VatCat = "S" | "Z" | "E" | "O";

export type ZatcaAddress = { street: string; building: string; district: string; city: string; postalZone: string; country?: string; additional?: string; /** the national address's 4-digit additional number (cbc:PlotIdentification) */ plot?: string };
export type ZatcaParty = { name: string; vatNumber?: string | null; crn?: string | null; otherId?: { scheme: string; value: string } | null; address?: ZatcaAddress | null };

export type ZatcaLine = {
  name: string;
  quantity: Decimal.Value;
  /** UN/ECE rec 20 unit, e.g. PCE, KGM, LTR, H87. */
  unitCode?: string;
  /** Net unit price, VAT excluded, after discounts. */
  price: Decimal.Value;
  /** The line's net amount (2 places) when it is fixed by the bill (fit.ts); else quantity × price. */
  net?: Decimal.Value | null;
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
  /** Document-level charges (shipping, other charges), net of VAT, in the category of the supply they follow (fit.ts). */
  charges?: Array<{ reason: string; /** UNTDID 7161 (BR-KSA-19): SAA shipping and handling, ZZZ other */ reasonCode?: string; net: Decimal.Value; cat: VatCat; rate: Decimal.Value; code?: string | null; exemptionReason?: string | null }>;
  /** Export invoice (standard only): InvoiceTypeCode name position 5 = 1 ("0100100") — docs/36 C4. */
  export?: boolean;
  /** SAR per one unit of `currency` when the bill isn't in SAR: the SAR TaxTotal is converted (BR-KSA-68, docs/36 C6). */
  sarRate?: Decimal.Value | null;
  /** What the buyer pays (the bill's grand total, after round-off, less any advance deducted); the difference is PayableRoundingAmount (BT-114). */
  payable?: Decimal.Value | null;
  /**
   * docs/36 Phase B2: advance invoices (386) deducted on this invoice — one zero-value line each (DocumentReference 386,
   * KSA-31 taxable / KSA-32 VAT of the part used, BR-KSA-82), and PrepaidAmount = Σ taxable + VAT (BR-KSA-80). The
   * invoice's own net, VAT and TaxInclusiveAmount stay whole; only PayableAmount drops.
   */
  prepaid?: Array<{ id: string; issueDate: string; issueTime: string; uuid?: string | null; taxable: Decimal.Value; tax: Decimal.Value; cat: VatCat; rate: Decimal.Value; code?: string | null; exemptionReason?: string | null }>;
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
const m2d = (v: Decimal.Value) => D(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

export type ZatcaTotals = {
  lineExtension: Decimal; charges: Decimal; taxExclusive: Decimal; tax: Decimal; taxInclusive: Decimal; rounding: Decimal; payable: Decimal;
  /** advances deducted (BT-113, incl. VAT) */
  prepaid: Decimal;
  lines: Array<{ net: Decimal; tax: Decimal }>;
  subtotals: Array<{ cat: VatCat; rate: Decimal; taxable: Decimal; tax: Decimal; code?: string | null; reason?: string | null }>;
};

/** Amounts as ZATCA checks them: lines rounded to 2 places, VAT per category from its taxable total (BR-S-09). */
export function totals(inv: Pick<ZatcaInvoice, "lines" | "charges" | "payable" | "prepaid">): ZatcaTotals {
  const lines = inv.lines.map((l) => {
    const net = (l.net != null ? D(l.net) : D(l.quantity).times(l.price)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return { net, tax: net.times(l.rate).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) };
  });
  const groups = new Map<string, ZatcaTotals["subtotals"][number]>();
  inv.lines.forEach((l, i) => {
    const k = `${l.cat}|${D(l.rate).toFixed(2)}|${l.exemptionCode ?? ""}`;
    const g = groups.get(k) ?? { cat: l.cat, rate: D(l.rate), taxable: D(0), tax: D(0), code: l.exemptionCode, reason: l.exemptionReason };
    g.taxable = g.taxable.plus(lines[i]!.net); groups.set(k, g);
  });
  for (const c of inv.charges ?? []) {
    const k = `${c.cat}|${D(c.rate).toFixed(2)}|${c.code ?? ""}`;
    const g = groups.get(k) ?? { cat: c.cat, rate: D(c.rate), taxable: D(0), tax: D(0), code: c.code, reason: c.exemptionReason };
    g.taxable = g.taxable.plus(m2d(c.net)); groups.set(k, g);
  }
  // a prepayment line's category needs its own breakdown group, even at 0.00 (SDK "Advance Payments" sample 2)
  for (const p of inv.prepaid ?? []) {
    const k = `${p.cat}|${D(p.rate).toFixed(2)}|${p.code ?? ""}`;
    if (!groups.has(k)) groups.set(k, { cat: p.cat, rate: D(p.rate), taxable: D(0), tax: D(0), code: p.code, reason: p.exemptionReason });
  }
  const subtotals = [...groups.values()].map((g) => ({ ...g, tax: g.taxable.times(g.rate).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) }));
  const lineExtension = lines.reduce((a, l) => a.plus(l.net), D(0));
  const charges = (inv.charges ?? []).reduce((a, c) => a.plus(m2d(c.net)), D(0));
  const tax = subtotals.reduce((a, g) => a.plus(g.tax), D(0));
  const taxExclusive = lineExtension.plus(charges), taxInclusive = taxExclusive.plus(tax);
  const prepaid = (inv.prepaid ?? []).reduce((a, p) => a.plus(m2d(p.taxable)).plus(m2d(p.tax)), D(0));
  const payable = inv.payable != null ? m2d(inv.payable) : taxInclusive.minus(prepaid);
  return { lineExtension, charges, taxExclusive, tax, taxInclusive, rounding: payable.minus(taxInclusive.minus(prepaid)), payable, prepaid, lines, subtotals };
}

/**
 * The line's price. ZATCA checks net = quantity × (price ÷ base quantity) (BR-KSA-EN16931-11); when a 6-place unit price
 * can't give the fixed net exactly, the price is the whole line with the quantity as its base quantity.
 */
function price(l: ZatcaLine, net: Decimal, cur: string) {
  const unit = l.net != null && !D(l.quantity).isZero() ? net.div(l.quantity) : D(l.price);
  const p6 = unit.toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
  if (l.net == null || D(l.quantity).times(p6).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).eq(net)) return el("cac:Price", null, txt("cbc:PriceAmount", p6.toFixed(), { currencyID: cur }));
  return el("cac:Price", null, txt("cbc:PriceAmount", net.toFixed(2), { currencyID: cur }), txt("cbc:BaseQuantity", D(l.quantity).toFixed(6), { unitCode: l.unitCode || "PCE" }));
}

const taxCategory = (name: string, cat: VatCat, rate: Decimal, code?: string | null, reason?: string | null) => el(name, null,
  txt("cbc:ID", cat, { schemeAgencyID: "6", schemeID: "UN/ECE 5305" }),
  txt("cbc:Percent", rate.toFixed(2)),
  cat !== "S" && code ? txt("cbc:TaxExemptionReasonCode", code) : null,
  cat !== "S" && (reason || (code && VATEX[code])) ? txt("cbc:TaxExemptionReason", reason || VATEX[code!]) : null,
  el("cac:TaxScheme", null, txt("cbc:ID", "VAT", { schemeAgencyID: "6", schemeID: "UN/ECE 5153" })));

const TYPE_CODE: Record<ZatcaDocType, string> = { invoice: "388", credit: "381", debit: "383", advance: "386" };

function address(a: ZatcaAddress) {
  return el("cac:PostalAddress", null,
    txt("cbc:StreetName", a.street),
    a.additional ? txt("cbc:AdditionalStreetName", a.additional) : null,
    txt("cbc:BuildingNumber", a.building),
    a.plot ? txt("cbc:PlotIdentification", a.plot) : null,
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
  // KSA-2: 01 standard / 02 simplified, then third party, nominal, export, summary, self-billed
  const name = `${inv.kind === "standard" ? "01" : "02"}00${inv.kind === "standard" && inv.export ? "1" : "0"}00`;
  const sarTax = cur === "SAR" || inv.sarRate == null ? t.tax : t.tax.times(inv.sarRate);
  const lines = inv.lines.map((l, i) => el("cac:InvoiceLine", null,
    txt("cbc:ID", i + 1),
    txt("cbc:InvoicedQuantity", D(l.quantity).toFixed(6), { unitCode: l.unitCode || "PCE" }),
    amt("cbc:LineExtensionAmount", t.lines[i]!.net, cur),
    el("cac:TaxTotal", null, amt("cbc:TaxAmount", t.lines[i]!.tax, cur), amt("cbc:RoundingAmount", t.lines[i]!.net.plus(t.lines[i]!.tax), cur)),
    el("cac:Item", null, txt("cbc:Name", l.name),
      el("cac:ClassifiedTaxCategory", null, txt("cbc:ID", l.cat), txt("cbc:Percent", D(l.rate).toFixed(2)), el("cac:TaxScheme", null, txt("cbc:ID", "VAT")))),
    price(l, t.lines[i]!.net, cur)));
  // advances deducted: every amount on the line is 0; the advance's taxable part and VAT sit in its TaxSubtotal
  const prepaidLines = (inv.prepaid ?? []).map((p, i) => el("cac:InvoiceLine", null,
    txt("cbc:ID", inv.lines.length + i + 1),
    txt("cbc:InvoicedQuantity", "0.000000", { unitCode: "PCE" }),
    amt("cbc:LineExtensionAmount", D(0), cur),
    el("cac:DocumentReference", null, txt("cbc:ID", p.id), p.uuid ? txt("cbc:UUID", p.uuid) : null, txt("cbc:IssueDate", p.issueDate), txt("cbc:IssueTime", p.issueTime), txt("cbc:DocumentTypeCode", "386")),
    el("cac:TaxTotal", null, amt("cbc:TaxAmount", D(0), cur), amt("cbc:RoundingAmount", D(0), cur),
      el("cac:TaxSubtotal", null, amt("cbc:TaxableAmount", m2d(p.taxable), cur), amt("cbc:TaxAmount", m2d(p.tax), cur),
        el("cac:TaxCategory", null, txt("cbc:ID", p.cat), txt("cbc:Percent", D(p.rate).toFixed(2)), el("cac:TaxScheme", null, txt("cbc:ID", "VAT"))))),
    el("cac:Item", null, txt("cbc:Name", "Prepayment adjustment"),
      el("cac:ClassifiedTaxCategory", null, txt("cbc:ID", p.cat), txt("cbc:Percent", D(p.rate).toFixed(2)), el("cac:TaxScheme", null, txt("cbc:ID", "VAT")))),
    el("cac:Price", null, amt("cbc:PriceAmount", D(0), cur))));
  const subtotals = t.subtotals.map((g) => el("cac:TaxSubtotal", null,
    amt("cbc:TaxableAmount", g.taxable, cur), amt("cbc:TaxAmount", g.tax, cur),
    taxCategory("cac:TaxCategory", g.cat, g.rate, g.code, g.reason)));
  // shipping / other charges (BG-21): a reason, the net amount and the VAT category they are charged in
  const charges = (inv.charges ?? []).map((c) => el("cac:AllowanceCharge", null,
    txt("cbc:ChargeIndicator", "true"), txt("cbc:AllowanceChargeReasonCode", c.reasonCode || "ZZZ"), txt("cbc:AllowanceChargeReason", c.reason || "Charges"), amt("cbc:Amount", m2d(c.net), cur),
    taxCategory("cac:TaxCategory", c.cat, D(c.rate), c.code, c.exemptionReason)));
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
    el("cac:PaymentMeans", null, txt("cbc:PaymentMeansCode", inv.paymentCode || "10"), inv.type === "credit" || inv.type === "debit" ? txt("cbc:InstructionNote", inv.reason || "Return of goods") : null),
    ...charges,
    // the VAT total in the tax currency (SAR) on its own, then the breakdown (BR-KSA-EN16931-08)
    el("cac:TaxTotal", null, amt("cbc:TaxAmount", sarTax, "SAR")),
    el("cac:TaxTotal", null, amt("cbc:TaxAmount", t.tax, cur), ...subtotals),
    el("cac:LegalMonetaryTotal", null,
      amt("cbc:LineExtensionAmount", t.lineExtension, cur), amt("cbc:TaxExclusiveAmount", t.taxExclusive, cur), amt("cbc:TaxInclusiveAmount", t.taxInclusive, cur),
      amt("cbc:AllowanceTotalAmount", D(0), cur),
      t.charges.gt(0) ? amt("cbc:ChargeTotalAmount", t.charges, cur) : null,
      amt("cbc:PrepaidAmount", t.prepaid, cur),
      t.rounding.isZero() ? null : amt("cbc:PayableRoundingAmount", t.rounding, cur),
      amt("cbc:PayableAmount", t.payable, cur)),
    ...lines, ...prepaidLines);
}

/** The hashed form: the invoice with the slots empty. */
export const hashedForm = (xml: string) => xml.replace(EXT_SLOT, "").replace(QR_SLOT, "");
