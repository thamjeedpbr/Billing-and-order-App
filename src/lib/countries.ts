import { COUNTRIES } from "./countries-data";
import { defaultTaxLabel } from "./tax-system";

/**
 * Country master (docs/03 §2a). One row per country drives a business's default currency and time zone, the dialling
 * code shown before every mobile number, and how those numbers are checked. The `countries` table holds the same rows
 * (same ids) for foreign keys and SQL; at run time the app reads this bundled list, so a client component can check a
 * number without a round trip. Safe to import from client components.
 */

/** Phone rules for the NATIONAL number (no country code, no leading 0) — the shape Quikpair stores in phone_validation. */
export type PhoneRules = {
  /** exact digit count … */
  length?: number;
  /** … or a range */
  min_length?: number;
  max_length?: number;
  /** JS regex source, anchored; also encodes which leading digits are allowed (UAE mobiles: 50/52/54/55/56/58…) */
  pattern?: string;
  example?: string;
};

export type CountryRow = {
  id: number;
  name: string;
  /** ISO 3166-1 alpha-2 */
  code: string;
  /** dialling code without "+", e.g. "91", "971" */
  dialCode: string;
  flag: string | null;
  phoneValidation: PhoneRules | null;
  currencyCode: string;
  currencySymbol: string;
  currencyName: string | null;
  currencyDecimals: number;
  currencyPosition: "before" | "after";
  timeZone: string;
  isActive: boolean;
  sortOrder: number;
};

export { COUNTRIES };

const byId = new Map(COUNTRIES.map((c) => [c.id, c]));
const byCode = new Map(COUNTRIES.map((c) => [c.code, c]));

/** Businesses made before the country master (and any without one) are Indian — the app's old fixed default. */
export const DEFAULT_COUNTRY_CODE = "IN";
export const DEFAULT_COUNTRY: CountryRow = byCode.get(DEFAULT_COUNTRY_CODE)!;

export const countryById = (id: number | null | undefined): CountryRow | undefined => (id == null ? undefined : byId.get(Number(id)));
export const countryByCode = (code: string | null | undefined): CountryRow | undefined => (code ? byCode.get(code.toUpperCase()) : undefined);

/** The business's country (falls back to India). */
export const businessCountry = (b: { countryId?: number | null } | null | undefined): CountryRow => countryById(b?.countryId) ?? DEFAULT_COUNTRY;

/** What the pickers offer: active countries in their sort order (plus `keep`, so a business on a since-hidden country still shows it). */
export function activeCountries(keep?: number | null): CountryRow[] {
  return COUNTRIES.filter((c) => c.isActive || c.id === keep).slice().sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

/** The country whose dialling code starts these digits (longest code wins: 971 before 97). */
export function countryByDialPrefix(digits: string): CountryRow | undefined {
  let best: CountryRow | undefined;
  for (const c of COUNTRIES) if (digits.startsWith(c.dialCode) && (!best || c.dialCode.length > best.dialCode.length)) best = c;
  return best;
}

export const countryLabel = (c: CountryRow) => `${c.flag ? c.flag + " " : ""}${c.name} (+${c.dialCode})`;

/**
 * The business fields a country fills in. They are only defaults: the business can still change its symbol,
 * placement, decimals or time zone afterwards. Decimals are capped at the 4 the money columns hold.
 */
export function countryDefaults(c: CountryRow) {
  return {
    countryId: c.id,
    currencyCode: c.currencyCode,
    currencySymbol: c.currencySymbol,
    currencyPlacement: c.currencyPosition,
    currencyPrecision: Math.min(4, Math.max(0, c.currencyDecimals)),
    timeZone: c.timeZone,
  };
}

/** A new business's country-derived columns: the defaults above plus its tax system's number label (GSTIN, TRN, VAT no.…). */
export function newBusinessFields(c: CountryRow) {
  return { ...countryDefaults(c), taxLabel1: defaultTaxLabel(c) };
}
