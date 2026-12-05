import { countryByDialPrefix, type CountryRow } from "./countries";
import { digitsOnly, nationalError, stripTrunk, type PhoneCheck } from "./phone-core";

export * from "./phone-core";

/**
 * Mobile numbers (docs/06 §17). Every number is stored WITH its country code, in E.164: "+919876543210",
 * "+971501234567", "+447400123456". A number typed without a code belongs to the business's country
 * (businesses.country_id); one typed with + or 00 keeps its own. Migration 0037 gave the numbers saved before this
 * rule their business's code. `formatPhone` / `showPhone` / `waNumber` still read an older digits-only value as a
 * home number, and placeholders ("-", zeros) are left alone.
 */

/**
 * Check and normalise what someone typed into a mobile field, for a business in `home`.
 * "050 123 4567", "+971 50 123 4567", "00971501234567" and "971501234567" all become "+971501234567" for a UAE business.
 */
export function normalizePhone(raw: string | null | undefined, home: CountryRow, opts: { required?: boolean; label?: string } = {}): PhoneCheck {
  const label = opts.label ?? "Mobile";
  const s = String(raw ?? "").trim();
  if (!s) return opts.required ? { ok: false, message: `${label} is required` } : { ok: true, value: null };
  if (/[a-z]/i.test(s)) return { ok: false, message: "Enter digits only" };
  let digits = digitsOnly(s);
  if (/^(\+|00)/.test(s)) {
    if (s.startsWith("00")) digits = digits.slice(2);
    if (digits.startsWith(home.dialCode)) {
      const nat = stripTrunk(digits.slice(home.dialCode.length));
      const err = nationalError(nat, home);
      return err ? { ok: false, message: err } : { ok: true, value: `+${home.dialCode}${nat}` };
    }
    const foreign = countryByDialPrefix(digits);
    if (foreign) {
      const nat = stripTrunk(digits.slice(foreign.dialCode.length));
      const err = nationalError(nat, foreign);
      return err ? { ok: false, message: err } : { ok: true, value: `+${foreign.dialCode}${nat}` };
    }
    if (digits.length < 8 || digits.length > 15) return { ok: false, message: "Enter the number with its country code, e.g. +44 7400123456" };
    return { ok: true, value: `+${digits}` };
  }
  const nat = stripTrunk(digits);
  const err = nationalError(nat, home);
  if (!err) return { ok: true, value: `+${home.dialCode}${nat}` };
  // typed with the country code but no "+" (971501234567)
  if (nat.startsWith(home.dialCode)) {
    const rest = stripTrunk(nat.slice(home.dialCode.length));
    if (!nationalError(rest, home)) return { ok: true, value: `+${home.dialCode}${rest}` };
  }
  return { ok: false, message: err };
}

/** For screens and prints: "+971 501234567"; a foreign number with its own code; old free text as it was. */
export function formatPhone(stored: string | null | undefined, home: Pick<CountryRow, "dialCode">): string {
  const s = String(stored ?? "").trim();
  if (!s) return "";
  if (/^\d+$/.test(s)) return `+${home.dialCode} ${s}`;
  if (/^\+\d+$/.test(s)) {
    const c = countryByDialPrefix(s.slice(1));
    return c ? `+${c.dialCode} ${s.slice(1 + c.dialCode.length)}` : s;
  }
  return s;
}


/** How each country groups its national number when printed (digit counts); others by length below. */
const GROUPS: Record<string, Record<number, number[]>> = {
  "91": { 10: [5, 5] },          // India: 95444 46002
  "966": { 9: [2, 3, 4] },       // Saudi Arabia: 50 123 4567
  "971": { 9: [2, 3, 4] },       // UAE: 50 123 4567
  "44": { 10: [4, 6] },          // UK: 7400 123456
  "1": { 10: [3, 3, 4] },        // US / Canada: 415 555 0123
};
const BY_LENGTH: Record<number, number[]> = { 7: [3, 4], 8: [4, 4], 9: [2, 3, 4], 10: [3, 3, 4], 11: [3, 4, 4] };

/**
 * For bills and printed documents: the number's own country code, then the national number in groups —
 * "+91 95444 46002", "+966 50 123 4567". Old free text prints as it was saved.
 */
export function printPhone(stored: string | null | undefined, home: Pick<CountryRow, "dialCode">): string {
  const f = formatPhone(stored, home);
  const m = /^\+(\d+) (\d+)$/.exec(f);
  if (!m) return f;
  const [, code, nat] = m as unknown as [string, string, string];
  const g = GROUPS[code]?.[nat.length] ?? BY_LENGTH[nat.length];
  if (!g) return f;
  let i = 0;
  return `+${code} ${g.map((n) => nat.slice(i, (i += n))).join(" ")}`;
}
