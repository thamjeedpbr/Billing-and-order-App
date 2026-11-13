import { cache } from "react";

/**
 * Cached Intl formatters. In the Workers runtime every `new Intl.*Format` (and therefore every `toLocaleString`)
 * costs several ms of CPU — a 30-row grid was burning ~1 s. Build each formatter once and reuse.
 */
const cache_ = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();
function nf(min: number, max: number) { const k = `n${min}${max}`; let f = cache_.get(k) as Intl.NumberFormat | undefined; if (!f) { f = new Intl.NumberFormat("en-IN", { minimumFractionDigits: min, maximumFractionDigits: max }); cache_.set(k, f); } return f; }
/**
 * The time zone dates are shown in: the signed-in business's (businesses.time_zone, from its country — docs/03 §2a).
 *  - server components: set per request by getSession() (React `cache` = one store per request);
 *  - the browser: set by CountryProvider from the session;
 *  - client components rendered on the server: pass `tz` (useTimeZone()) so server and browser print the same text,
 *    or React's hydration fails (error #418).
 * Platform screens with no business fall back to India.
 */
export const DEFAULT_TIME_ZONE = "Asia/Kolkata";
const requestZone = cache((): { tz: string | null } => ({ tz: null }));
let browserZone: string | null = null;
export function setDisplayTimeZone(tz: string | null | undefined) {
  if (!tz) return;
  if (typeof window !== "undefined") browserZone = tz;
  else requestZone().tz = tz;
}
export function displayTimeZone(): string {
  return requestZone().tz ?? (typeof window !== "undefined" ? browserZone : null) ?? DEFAULT_TIME_ZONE;
}
function df(kind: "date" | "datetime" | "time" | "short", tz?: string | null) {
  const zone = tz || displayTimeZone();
  const k = `d${kind}${zone}`;
  let f = cache_.get(k) as Intl.DateTimeFormat | undefined;
  if (!f) {
    const opts: Intl.DateTimeFormatOptions = kind === "date" ? { day: "2-digit", month: "2-digit", year: "numeric" } : kind === "short" ? { day: "2-digit", month: "short", year: "numeric" } : kind === "time" ? { hour: "2-digit", minute: "2-digit" } : { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" };
    try { f = new Intl.DateTimeFormat("en-IN", { ...opts, timeZone: zone }); } catch { f = new Intl.DateTimeFormat("en-IN", { ...opts, timeZone: DEFAULT_TIME_ZONE }); }
    cache_.set(k, f);
  }
  return f;
}
const toDate = (d: Date | string | number) => (d instanceof Date ? d : new Date(d));
/** 1,23,456.78 (Indian grouping). */
export const num2 = (v: string | number | null | undefined) => nf(2, 2).format(Number(v ?? 0));
/** Whole/fractional quantity without forced decimals: 20 · 2.5 · 0.125 */
export const qty = (v: string | number | null | undefined) => nf(0, 3).format(Number(v ?? 0));
export const money = (v: string | number | null | undefined, sym = "₹") => `${sym}${num2(v)}`;
// a calendar day ("2026-03-31", a `date` column) is not a moment: print it as it is, whatever the time zone
const dayOnly = (d: Date | string | number) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
export const fmtDate = (d: Date | string | number | null | undefined, tz?: string | null) => (d ? df("date", dayOnly(d) ? "UTC" : tz).format(toDate(d)) : "—");
export const fmtDateShort = (d: Date | string | number | null | undefined, tz?: string | null) => (d ? df("short", dayOnly(d) ? "UTC" : tz).format(toDate(d)) : "—");
export const fmtDateTime = (d: Date | string | number | null | undefined, tz?: string | null) => (d ? df("datetime", tz).format(toDate(d)) : "—");
export const fmtTime = (d: Date | string | number | null | undefined, tz?: string | null) => (d ? df("time", tz).format(toDate(d)) : "—");
/** How a sold item is named: "Broiler" for the core item, "Broiler - Alpha" for a variant / size (modules/products.md §Variants). */
export const itemName = (product: string, variation: string | null | undefined) => (variation && variation !== "DEFAULT" ? `${product} - ${variation}` : product);
