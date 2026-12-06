import type { CountryRow, PhoneRules } from "./countries";
import { plainSigns } from "@/lib/currency-signs";

/**
 * The part of lib/phone.ts that needs no country list — what the phone field in the browser loads, so the 69-country
 * list stays out of every screen's bundle until someone opens the country-code dropdown (docs/06 §17).
 */
export type PhoneCheck = { ok: true; value: string | null } | { ok: false; message: string };

export const digitsOnly = (s: string) => s.replace(/\D/g, "");
export const stripTrunk = (s: string) => s.replace(/^0+/, "");

/** Why `national` is not a valid number for `c` (null = fine). */
export function nationalError(national: string, c: Pick<CountryRow, "name" | "phoneValidation">): string | null {
  const r: PhoneRules = c.phoneValidation ?? {};
  const eg = r.example ? ` (e.g. ${r.example})` : "";
  if (!/^\d+$/.test(national)) return "Enter digits only";
  if (r.length && national.length !== r.length) return `Must be ${r.length} digits for ${c.name}${eg}`;
  if (r.min_length && national.length < r.min_length) return `Must be at least ${r.min_length} digits for ${c.name}${eg}`;
  if (r.max_length && national.length > r.max_length) return `Must be at most ${r.max_length} digits for ${c.name}${eg}`;
  if (!r.length && !r.min_length && !r.max_length && (national.length < 4 || national.length > 14)) return `Not a valid ${c.name} number${eg}`;
  if (r.pattern && !new RegExp(r.pattern).test(national)) return `Not a valid ${c.name} mobile number${eg}`;
  return null;
}

/**
 * A number typed into a field whose country is already chosen (`c`): drops spaces, a trunk 0 and a repeated
 * country code, then checks it. Returns the national number.
 */
export function checkNational(raw: string | null | undefined, c: Pick<CountryRow, "name" | "dialCode" | "phoneValidation">, opts: { required?: boolean; label?: string } = {}): PhoneCheck {
  const s = String(raw ?? "").trim();
  if (!s) return opts.required ? { ok: false, message: `${opts.label ?? "Mobile"} is required` } : { ok: true, value: null };
  if (/[a-z]/i.test(s)) return { ok: false, message: "Enter digits only" };
  let d = digitsOnly(s);
  if (s.startsWith("00")) d = d.slice(2);
  const nat = stripTrunk(d);
  const err = nationalError(nat, c);
  if (!err) return { ok: true, value: nat };
  if (nat.startsWith(c.dialCode)) {
    const rest = stripTrunk(nat.slice(c.dialCode.length));
    if (!nationalError(rest, c)) return { ok: true, value: rest };
  }
  return { ok: false, message: err };
}

/** The stored form of a national number in country `c`: "+<code><number>" (docs/06 §17). */
export const joinPhone = (national: string, c: Pick<CountryRow, "dialCode">) =>
  !national ? "" : `+${c.dialCode}${national}`;

/**
 * The number wa.me wants (country code + national number, digits only). A home number gets the business's dialling
 * code — never an assumed 91. Older values that already carry the code (919876543210) are left as they are.
 */
export function waNumber(stored: string | null | undefined, home: Pick<CountryRow, "dialCode" | "phoneValidation">): string {
  const s = String(stored ?? "").trim();
  if (!s) return "";
  const d = digitsOnly(s);
  if (s.startsWith("+")) return d;
  if (s.startsWith("00")) return d.slice(2);
  const nat = stripTrunk(d);
  const r = home.phoneValidation ?? {};
  const max = r.length ?? r.max_length ?? 12;
  if (nat.startsWith(home.dialCode) && nat.length > max) return nat;
  return home.dialCode + nat;
}

/**
 * A wa.me click-to-chat link (empty number = WhatsApp asks whom to send it to). The new riyal / dirham signs go as
 * "SAR" / "AED": the customer's phone may not draw them yet (lib/currency-signs.ts).
 */
export const waLink = (stored: string | null | undefined, home: Pick<CountryRow, "dialCode" | "phoneValidation">, text: string) =>
  `https://wa.me/${waNumber(stored, home)}?text=${encodeURIComponent(plainSigns(text))}`;

/** Placeholder / hint under a mobile field: "e.g. 501234567". */
export const phonePlaceholder = (c: Pick<CountryRow, "phoneValidation">) => (c.phoneValidation?.example ? `e.g. ${c.phoneValidation.example}` : "");

/**
 * A stored number for screens and prints without the country list: "+91 9876543210" for a number in the business's
 * own country; a "+" number, the walk-in placeholder or old free text as it is. (lib/phone.ts formatPhone also splits
 * a foreign code from its number.)
 */
export function showPhone(stored: string | null | undefined, home: Pick<CountryRow, "dialCode">): string {
  const s = String(stored ?? "").trim();
  if (!s || /^0+$/.test(s) || s === "-") return s;
  if (/^\d+$/.test(s)) return `+${home.dialCode} ${s}`; // saved before numbers carried their code
  // "+919876543210" → "+91 9876543210" (another country's number is shown whole: no list here to split its code)
  if (s.startsWith(`+${home.dialCode}`) && /^\+\d+$/.test(s)) return `+${home.dialCode} ${s.slice(1 + home.dialCode.length)}`;
  return s;
}
