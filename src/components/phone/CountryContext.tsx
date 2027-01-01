"use client";
import { createContext, useContext, type ReactNode } from "react";
import type { CountryRow } from "@/lib/countries";
import { DEFAULT_TIME_ZONE, setDisplayCurrency, setDisplayTimeZone } from "@/lib/format";
import type { TaxWords } from "@/lib/tax-system";

/**
 * The signed-in business's country for client components (docs/03 §2a): the +code every phone field starts with, how
 * numbers are checked, and the code WhatsApp links use. The layout passes the one row from the session, so screens
 * never load the whole country list (the phone field's dropdown loads it on click).
 */
// India: the default for a business without a country (tests/phone.test.ts checks it equals the master row)
export const INDIA: CountryRow = { id: 22, name: "India", code: "IN", dialCode: "91", flag: "🇮🇳", phoneValidation: { length: 10, pattern: "^[6-9]\\d{9}$", example: "9876543210" }, currencyCode: "INR", currencySymbol: "₹", currencyName: "Indian Rupee", currencyDecimals: 2, currencyPosition: "before", timeZone: "Asia/Kolkata", isActive: true, sortOrder: 22 };

const Ctx = createContext<CountryRow>(INDIA);
const TzCtx = createContext<string>(DEFAULT_TIME_ZONE);
const GST_WORDS: TaxWords = { system: "gst", tax: "GST", number: "GSTIN", india: true, invoiceTitle: "Tax Invoice", returnName: "GSTR-3B", zatca: false, country: "IN", uae: false };
const TaxCtx = createContext<TaxWords>(GST_WORDS);
const OriginCtx = createContext<string | null>(null);

/** `timeZone` is the business's own (businesses.time_zone: its country's by default, editable in Settings › Business). */
/** `tax`: the business's tax system words (lib/tax-system.ts taxWords) — GSTIN or TRN, and whether India-only fields show. */
/** `currency`: the business's code, symbol and side (Settings › Business) — what money() / fmt() print in the browser. */
type Currency = { currencyCode?: string | null; currencySymbol?: string | null; currencyPlacement?: string | null };
/** `publicOrigin`: where customer links point (lib/public-origin.ts) — the website, also on a shop PC. */
export function CountryProvider({ country, timeZone, tax, currency, publicOrigin, children }: { country: CountryRow; timeZone?: string | null; tax?: TaxWords; currency?: Currency | null; publicOrigin?: string | null; children: ReactNode }) {
  const tz = timeZone || country.timeZone || DEFAULT_TIME_ZONE;
  // the browser's default for fmtDate & co. (set during render, so it is in place before any child prints a date)
  if (typeof window !== "undefined") setDisplayTimeZone(tz);
  if (typeof window !== "undefined") setDisplayCurrency(currency ?? { currencyCode: country.currencyCode, currencySymbol: country.currencySymbol, currencyPlacement: country.currencyPosition });
  return <Ctx.Provider value={country}><TzCtx.Provider value={tz}><TaxCtx.Provider value={tax ?? GST_WORDS}><OriginCtx.Provider value={publicOrigin ?? null}>{children}</OriginCtx.Provider></TaxCtx.Provider></TzCtx.Provider></Ctx.Provider>;
}

export const useBusinessCountry = () => useContext(Ctx);
/**
 * The business's time zone. Client components pass it to fmtDate / fmtDateTime / fmtTime (`fmtDate(x, tz)`): on the
 * server they render outside the request's own store, so without it the server and browser would print different text.
 */
export const useTimeZone = () => useContext(TzCtx);

/** The business's tax words: `tax` ("GST" / "VAT"), `number` ("GSTIN" / "TRN"), `india` (show HSN, GST state code, GST type). */
export const useTaxWords = () => useContext(TaxCtx);

/**
 * The start of a customer link (`${origin}/i/…`): the website's address, also on a shop PC whose own address
 * (127.0.0.1, the shop Wi-Fi) a customer's phone can't open; else the address in use. Call it while rendering.
 */
export function usePublicOrigin(): string {
  const o = useContext(OriginCtx);
  return o ?? (typeof window !== "undefined" ? window.location.origin : "");
}
