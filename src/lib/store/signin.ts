import { countryByDialPrefix } from "@/lib/countries";

/**
 * docs/27 §6 / §6a — the shop-front sign-in's rules: limits, codes, what a customer may type. Pure: no database, no
 * "server-only", nothing kept per request (safe at module scope on Workers).
 */

export const OTP = {
  /** digits in a code */
  length: 6,
  /** a code works this long */
  ttlMs: 5 * 60_000,
  /** wrong tries before the code stops working */
  maxAttempts: 5,
  /** a new code for the same number only after this long */
  resendMs: 30_000,
  /** codes for one number in `phoneWindowMs` */
  perPhone: 3,
  phoneWindowMs: 15 * 60_000,
  /** codes asked for from one IP in an hour */
  perIp: 10,
  /** codes one business sends a day unless its settings say otherwise (settings.ecommerce.otpDailyLimit) */
  dailyDefault: 300,
  /** a number WhatsApp couldn't deliver to isn't tried again for this long */
  notOnWhatsappMs: 60 * 60_000,
} as const;

export const SESSION = {
  /** a customer stays signed in this long after their last call */
  days: 90,
  /** signed-in devices per customer; the oldest is signed out beyond this */
  maxPerCustomer: 10,
  /** last-used is written at most this often */
  touchMs: 60 * 60_000,
} as const;

export const CUSTOMER_TOKEN_PREFIX = "bo_ct_";
const CUSTOMER_TOKEN_RE = /^bo_ct_[A-Za-z0-9_-]{43}$/;
export const looksLikeCustomerToken = (t: string) => CUSTOMER_TOKEN_RE.test(t);

/** A uniformly random code of OTP.length digits (rejection sampling: no digit is likelier than another). */
export function newOtpCode(): string {
  let out = "";
  const buf = new Uint8Array(16);
  while (out.length < OTP.length) {
    crypto.getRandomValues(buf);
    for (const b of buf) if (b < 250 && out.length < OTP.length) out += String(b % 10);
  }
  return out;
}

/** What the code is stored as: tied to the number, so one number's hash says nothing about another's. */
export const otpHashInput = (phone: string, code: string) => `otp:${phone}:${code}`;
export const phoneHashInput = (businessId: number, phone: string) => `phone:${businessId}:${phone}`;

/** "+919876543210" → "+91 ••••••3210" — enough for the customer to recognise, nothing for anyone else. */
export function maskPhone(e164: string, dialCode: string): string {
  const own = e164.startsWith(`+${dialCode}`) ? dialCode : (countryByDialPrefix(e164.slice(1))?.dialCode ?? "");
  const rest = e164.slice(1 + own.length);
  return `+${own}${own ? " " : ""}${"•".repeat(Math.max(0, rest.length - 4))}${rest.slice(-4)}`;
}

// ── What the customer types ────────────────────────────────────────────────────────────────────────────────────────

export type FieldProblem = { field: string; message: string };

const text = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : v == null ? "" : null);

/** A person's name: 1–80 characters, at least one letter. */
export function checkName(v: unknown): { ok: true; value: string } | { ok: false; problem: FieldProblem } {
  const t = text(v);
  if (t === null) return { ok: false, problem: { field: "name", message: "name must be text" } };
  if (!t) return { ok: false, problem: { field: "name", message: "Enter the customer's name" } };
  if (t.length > 80) return { ok: false, problem: { field: "name", message: "name is 80 characters at most" } };
  if (!/\p{L}/u.test(t)) return { ok: false, problem: { field: "name", message: "The name needs at least one letter" } };
  return { ok: true, value: t };
}

/** "" / null = no email; anything else must look like one. */
export function checkEmail(v: unknown): { ok: true; value: string | null } | { ok: false; problem: FieldProblem } {
  const t = text(v);
  if (t === null) return { ok: false, problem: { field: "email", message: "email must be text" } };
  if (!t) return { ok: true, value: null };
  if (t.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return { ok: false, problem: { field: "email", message: "This email address doesn't look right" } };
  return { ok: true, value: t.toLowerCase() };
}

export type AddressInput = {
  label: string; line1: string; line2: string | null; landmark: string | null; city: string | null; state: string | null; zipCode: string | null;
  latitude: string | null; longitude: string | null; isDefault: boolean;
};

const ADDRESS_TEXT: Array<[keyof AddressInput, number]> = [["label", 30], ["line1", 200], ["line2", 200], ["landmark", 120], ["city", 80], ["state", 80], ["zipCode", 12]];

/**
 * An address from the shop front. `partial` (PATCH) checks only the fields sent. A pin is both latitude and longitude
 * or neither, in range, kept to 7 decimals (the column's scale).
 */
export function checkAddress(body: Record<string, unknown>, partial = false): { ok: true; value: Partial<AddressInput> } | { ok: false; problem: FieldProblem } {
  const out: Partial<AddressInput> = {};
  for (const [k, max] of ADDRESS_TEXT) {
    if (!(k in body)) continue;
    const t = text(body[k]);
    if (t === null) return { ok: false, problem: { field: k, message: `${k} must be text` } };
    if (t.length > max) return { ok: false, problem: { field: k, message: `${k} is ${max} characters at most` } };
    (out as Record<string, unknown>)[k] = t || null;
  }
  if (!partial) {
    if (!out.line1) return { ok: false, problem: { field: "line1", message: "Enter the house / building and street" } };
    out.label ??= "Home";
  } else if ("line1" in out && !out.line1) return { ok: false, problem: { field: "line1", message: "line1 can't be empty" } };
  if ("label" in out && !out.label) out.label = "Home";
  if (out.zipCode && !/^[A-Za-z0-9 -]{3,12}$/.test(out.zipCode)) return { ok: false, problem: { field: "zipCode", message: "This PIN / postal code doesn't look right" } };

  const hasLat = "latitude" in body, hasLng = "longitude" in body;
  if (hasLat || hasLng) {
    const la = body.latitude, lo = body.longitude;
    if ((la === null || la === "") && (lo === null || lo === "")) { out.latitude = null; out.longitude = null; }
    else {
      const lat = Number(la), lng = Number(lo);
      if (!hasLat || !hasLng || !Number.isFinite(lat) || !Number.isFinite(lng) || typeof la === "boolean" || typeof lo === "boolean") return { ok: false, problem: { field: "latitude", message: "Send latitude and longitude together, as numbers" } };
      if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return { ok: false, problem: { field: "latitude", message: "latitude / longitude are out of range" } };
      if (lat === 0 && lng === 0) return { ok: false, problem: { field: "latitude", message: "0, 0 is not a real pin — leave the pin out instead" } };
      out.latitude = lat.toFixed(7); out.longitude = lng.toFixed(7);
    }
  } else if (!partial) { out.latitude = null; out.longitude = null; }

  if ("isDefault" in body) {
    if (typeof body.isDefault !== "boolean") return { ok: false, problem: { field: "isDefault", message: "isDefault must be true or false" } };
    out.isDefault = body.isDefault;
  } else if (!partial) out.isDefault = false;
  return { ok: true, value: out };
}

export const MAX_ONLINE_ADDRESSES = 10;
