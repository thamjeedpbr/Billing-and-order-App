"use client";
import { createContext, useContext, type ReactNode } from "react";
import type { CountryRow } from "@/lib/countries";
import { DEFAULT_TIME_ZONE, setDisplayTimeZone } from "@/lib/format";

/**
 * The signed-in business's country for client components (docs/03 §2a): the +code every phone field starts with, how
 * numbers are checked, and the code WhatsApp links use. The layout passes the one row from the session, so screens
 * never load the whole country list (the phone field's dropdown loads it on click).
 */
// India: the default for a business without a country (tests/phone.test.ts checks it equals the master row)
export const INDIA: CountryRow = { id: 22, name: "India", code: "IN", dialCode: "91", flag: "🇮🇳", phoneValidation: { length: 10, pattern: "^[6-9]\\d{9}$", example: "9876543210" }, currencyCode: "INR", currencySymbol: "₹", currencyName: "Indian Rupee", currencyDecimals: 2, currencyPosition: "before", timeZone: "Asia/Kolkata", isActive: true, sortOrder: 22 };

const Ctx = createContext<CountryRow>(INDIA);
const TzCtx = createContext<string>(DEFAULT_TIME_ZONE);

/** `timeZone` is the business's own (businesses.time_zone: its country's by default, editable in Settings › Business). */
export function CountryProvider({ country, timeZone, children }: { country: CountryRow; timeZone?: string | null; children: ReactNode }) {
  const tz = timeZone || country.timeZone || DEFAULT_TIME_ZONE;
  // the browser's default for fmtDate & co. (set during render, so it is in place before any child prints a date)
  if (typeof window !== "undefined") setDisplayTimeZone(tz);
  return <Ctx.Provider value={country}><TzCtx.Provider value={tz}>{children}</TzCtx.Provider></Ctx.Provider>;
}

export const useBusinessCountry = () => useContext(Ctx);
/**
 * The business's time zone. Client components pass it to fmtDate / fmtDateTime / fmtTime (`fmtDate(x, tz)`): on the
 * server they render outside the request's own store, so without it the server and browser would print different text.
 */
export const useTimeZone = () => useContext(TzCtx);
