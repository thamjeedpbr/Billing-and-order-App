import { countryByDialPrefix, type CountryRow } from "./countries";
import { digitsOnly, nationalError, stripTrunk, type PhoneCheck } from "./phone-core";

export * from "./phone-core";

/**
 * Mobile numbers (docs/06 §Phone numbers). How they are stored:
 *
 *  - a number in the BUSINESS's own country is stored as its national number: digits only, no country code, no
 *    leading 0 ("501234567" for a UAE shop, "9876543210" for an Indian one) — the same as Quikpair, and what every
 *    number already in the database looks like. The country comes from the business (businesses.country_id).
 *  - a number from ANOTHER country is stored in E.164 with its "+" ("+447400123456"): typed with + or 00 in front.
 *
 * So a stored value is either all digits (home) or starts with "+" (foreign) — `formatPhone` and `waNumber` read both,
 * and still cope with older free-text values ("+91 98765 43210", "09876543210").
 */

/**
 * Check and normalise what someone typed into a mobile field, for a business in `home`.
 * "050 123 4567", "+971 50 123 4567", "00971501234567" and "971501234567" all become "501234567" for a UAE business.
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
      return err ? { ok: false, message: err } : { ok: true, value: nat };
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
  if (!err) return { ok: true, value: nat };
  // typed with the country code but no "+" (971501234567)
  if (nat.startsWith(home.dialCode)) {
    const rest = stripTrunk(nat.slice(home.dialCode.length));
    if (!nationalError(rest, home)) return { ok: true, value: rest };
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

