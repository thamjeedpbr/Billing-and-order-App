import { countryById, DEFAULT_COUNTRY, type CountryRow } from "./countries";

/**
 * The business's tax system (docs/modules/tax-and-invoice-templates.md §Tax systems). The tax engine itself
 * (components → categories → rules, services/tax.ts) is the same for every system; the system decides
 *   • which rates a new business starts with (seed-defaults.ts `seedTaxPreset`),
 *   • the words on screens and invoices (GSTIN / TRN / VAT no., "GST details" / "VAT details"),
 *   • which India-only fields show (HSN, GST state codes, GST registration type) and which tax reports are listed,
 *   • country add-ons on the bill (Saudi Arabia: the ZATCA QR code).
 *
 * Stored in `businesses.settings.tax.system`; a business without one gets its country's default (India → GST, a
 * country with a VAT preset → VAT, anywhere else → no tax). Safe to import from client components.
 */
export type TaxSystem = "gst" | "vat" | "none";
export const TAX_SYSTEMS: Array<{ value: TaxSystem; label: string; hint: string }> = [
  { value: "gst", label: "India GST", hint: "CGST / SGST / IGST by place of supply, HSN, GSTR-1 and GSTR-3B" },
  { value: "vat", label: "VAT", hint: "One VAT on every bill: standard, reduced, zero-rated and exempt items, and a VAT return" },
  { value: "none", label: "No tax", hint: "Bills without tax — the business is not registered for tax" },
];

/**
 * A country's VAT (or VAT-like GST) as a new business starts with it. Only data: every preset runs on the same engine.
 * Rates are the standard ones at the time of writing — the business edits them in Settings › Taxes.
 */
export type VatPreset = {
  /** Name of the tax component on bills: "VAT" mostly; Australia, New Zealand and Singapore call theirs GST. */
  tax: string;
  standard: number;
  reduced?: number[];
  /** The tax number's label on invoices and the business profile. */
  numberLabel: string;
  /** Title printed on a taxed invoice. */
  invoiceTitle: string;
  /** Name of the periodic return. */
  returnName: string;
  /** Saudi Arabia: every invoice carries the ZATCA (Fatoorah) QR code. */
  zatca?: boolean;
  /** Seed reverse-charge purchase categories (imported goods / services, the buyer accounts for the VAT) — the UAE's VAT 201 boxes 3, 6 and 10. */
  reverseCharge?: boolean;
};
/** Countries whose bills are read in Arabic: products get an Arabic name (form, import), printed under the name. */
export const ARABIC_COUNTRIES = new Set(["SA", "AE", "BH", "OM", "QA", "KW", "EG", "JO", "LB", "IQ", "YE", "SY", "LY", "TN", "DZ", "MA", "SD", "PS"]);

export const VAT_PRESETS: Record<string, VatPreset> = {
  AE: { tax: "VAT", standard: 5, numberLabel: "TRN", invoiceTitle: "Tax Invoice", returnName: "VAT 201", reverseCharge: true },
  SA: { tax: "VAT", standard: 15, numberLabel: "VAT no.", invoiceTitle: "Tax Invoice · فاتورة ضريبية", returnName: "VAT return", zatca: true },
  BH: { tax: "VAT", standard: 10, numberLabel: "VAT no.", invoiceTitle: "Tax Invoice", returnName: "VAT return" },
  OM: { tax: "VAT", standard: 5, numberLabel: "VATIN", invoiceTitle: "Tax Invoice", returnName: "VAT return" },
  GB: { tax: "VAT", standard: 20, reduced: [5], numberLabel: "VAT no.", invoiceTitle: "VAT Invoice", returnName: "VAT return" },
  IE: { tax: "VAT", standard: 23, reduced: [13.5, 9], numberLabel: "VAT no.", invoiceTitle: "VAT Invoice", returnName: "VAT 3" },
  DE: { tax: "MwSt", standard: 19, reduced: [7], numberLabel: "USt-IdNr.", invoiceTitle: "Rechnung", returnName: "Umsatzsteuer-Voranmeldung" },
  FR: { tax: "TVA", standard: 20, reduced: [10, 5.5], numberLabel: "N° TVA", invoiceTitle: "Facture", returnName: "Déclaration de TVA" },
  ES: { tax: "IVA", standard: 21, reduced: [10, 4], numberLabel: "NIF IVA", invoiceTitle: "Factura", returnName: "Modelo 303" },
  IT: { tax: "IVA", standard: 22, reduced: [10, 5, 4], numberLabel: "Partita IVA", invoiceTitle: "Fattura", returnName: "Liquidazione IVA" },
  NL: { tax: "BTW", standard: 21, reduced: [9], numberLabel: "BTW-nummer", invoiceTitle: "Factuur", returnName: "BTW-aangifte" },
  ZA: { tax: "VAT", standard: 15, numberLabel: "VAT no.", invoiceTitle: "Tax Invoice", returnName: "VAT201" },
  KE: { tax: "VAT", standard: 16, numberLabel: "PIN", invoiceTitle: "Tax Invoice", returnName: "VAT return" },
  EG: { tax: "VAT", standard: 14, numberLabel: "Tax reg. no.", invoiceTitle: "Tax Invoice", returnName: "VAT return" },
  AU: { tax: "GST", standard: 10, numberLabel: "ABN", invoiceTitle: "Tax Invoice", returnName: "BAS" },
  NZ: { tax: "GST", standard: 15, numberLabel: "GST no.", invoiceTitle: "Tax Invoice", returnName: "GST return" },
  SG: { tax: "GST", standard: 9, numberLabel: "GST reg. no.", invoiceTitle: "Tax Invoice", returnName: "GST F5" },
};
/** A country with no preset still gets VAT's shape (0 % and exempt); its standard rate is added in Settings › Taxes. */
export const GENERIC_VAT: VatPreset = { tax: "VAT", standard: 0, numberLabel: "VAT no.", invoiceTitle: "Tax Invoice", returnName: "VAT return" };

/**
 * The systems a country may use: GST (CGST / SGST / IGST, GSTR) only in India; VAT (with the country's preset and its
 * add-ons — ZATCA in Saudi Arabia, VAT 201 and PINT AE in the UAE) everywhere else; "No tax" anywhere.
 */
export function allowedTaxSystems(country: CountryRow): TaxSystem[] {
  return country.code === "IN" ? ["gst", "none"] : ["vat", "none"];
}

export function defaultTaxSystem(country: CountryRow): TaxSystem {
  if (country.code === "IN") return "gst";
  return VAT_PRESETS[country.code] ? "vat" : "none";
}

type BizLike = { countryId?: number | null; settings?: unknown } | null | undefined;

export function taxSystemOf(b: BizLike): TaxSystem {
  const v = ((b?.settings as { tax?: { system?: unknown } } | undefined)?.tax?.system);
  const country = countryById(b?.countryId) ?? DEFAULT_COUNTRY;
  // a stored system the country can't use (GST outside India, VAT in India) falls back to the country's own
  if ((v === "gst" || v === "vat" || v === "none") && allowedTaxSystems(country).includes(v)) return v;
  return defaultTaxSystem(country);
}

/** The VAT preset of the business's country (generic when it has none). */
export function vatPresetOf(b: BizLike): VatPreset {
  return VAT_PRESETS[(countryById(b?.countryId) ?? DEFAULT_COUNTRY).code] ?? GENERIC_VAT;
}

export type TaxWords = {
  system: TaxSystem;
  /** ISO country code of the business ("IN", "SA", "AE"…): country add-ons switch on it. */
  country: string;
  /** United Arab Emirates on VAT: VAT 201 by emirate, PINT AE e-invoice export. */
  uae: boolean;
  /** "GST", "VAT", "MwSt"…; "Tax" with no tax system. */
  tax: string;
  /** Label of a tax number: "GSTIN", "TRN", "VAT no."… */
  number: string;
  /** India-only fields: HSN on products, GST state codes, GST registration type on contacts. */
  india: boolean;
  invoiceTitle: string;
  returnName: string;
  zatca: boolean;
};

/** Words and switches for screens and prints. The business's own tax label (Settings › Business) wins for its number. */
export function taxWords(b: (NonNullable<BizLike> & { taxLabel1?: string | null }) | null | undefined): TaxWords {
  const system = taxSystemOf(b);
  const country = (countryById(b?.countryId) ?? DEFAULT_COUNTRY).code;
  if (system === "gst") return { system, country, uae: false, tax: "GST", number: "GSTIN", india: true, invoiceTitle: "Tax Invoice", returnName: "GSTR-3B", zatca: false };
  if (system === "none") return { system, country, uae: false, tax: "Tax", number: b?.taxLabel1 || "Tax no.", india: false, invoiceTitle: "Invoice", returnName: "", zatca: false };
  const p = vatPresetOf(b);
  // add-ons only for their own country: the ZATCA QR for Saudi Arabia, VAT 201 / PINT AE for the UAE
  return { system, country, uae: country === "AE", tax: p.tax, number: p.numberLabel, india: false, invoiceTitle: p.invoiceTitle, returnName: p.returnName, zatca: country === "SA" && !!p.zatca };
}

/** The tax number label a new business starts with. */
export function defaultTaxLabel(country: CountryRow, system: TaxSystem = defaultTaxSystem(country)): string {
  if (system === "gst") return "GSTIN";
  if (system === "vat") return (VAT_PRESETS[country.code] ?? GENERIC_VAT).numberLabel;
  return "Tax no.";
}
