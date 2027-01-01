import { requestCache } from "@/lib/request-cache";

/**
 * Cached Intl formatters. In the Workers runtime every `new Intl.*Format` (and therefore every `toLocaleString`)
 * costs several ms of CPU — a 30-row grid was burning ~1 s. Build each formatter once and reuse.
 */
const cache_ = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();
function nf(min: number, max: number) { const loc = groupLocale(); const k = `n${min}${max}${loc}`; let f = cache_.get(k) as Intl.NumberFormat | undefined; if (!f) { f = new Intl.NumberFormat(loc, { minimumFractionDigits: min, maximumFractionDigits: max }); cache_.set(k, f); } return f; }
/**
 * The currency amounts are shown in: the signed-in business's (businesses.currency_code / _symbol / _placement, from its
 * country — Settings › Business). Set the same way as the time zone below: per request by getSession(), in the browser
 * by CountryProvider. Platform screens with no business fall back to India (₹, before, 1,23,456.78).
 */
export type DisplayCurrency = { code: string; symbol: string; placement: "before" | "after" };
const INDIA_CURRENCY: DisplayCurrency = { code: "INR", symbol: "₹", placement: "before" };
const requestCurrency = requestCache((): { c: DisplayCurrency | null } => ({ c: null }));
let browserCurrency: DisplayCurrency | null = null;
export function setDisplayCurrency(b: { currencyCode?: string | null; currencySymbol?: string | null; currencyPlacement?: string | null } | null | undefined) {
  if (!b?.currencyCode && !b?.currencySymbol) return;
  const c: DisplayCurrency = { code: (b.currencyCode || "INR").toUpperCase(), symbol: b.currencySymbol || b.currencyCode || "₹", placement: b.currencyPlacement === "after" ? "after" : "before" };
  if (typeof window !== "undefined") browserCurrency = c;
  else requestCurrency().c = c;
}
export function displayCurrency(): DisplayCurrency {
  return requestCurrency().c ?? (typeof window !== "undefined" ? browserCurrency : null) ?? INDIA_CURRENCY;
}
// lakh / crore grouping (1,23,456.78) where the money is counted that way; everywhere else 123,456.78
const LAKH = new Set(["INR", "PKR", "NPR", "BDT"]);
const groupLocale = () => (LAKH.has(displayCurrency().code) ? "en-IN" : "en-US");
/**
 * The time zone dates are shown in: the signed-in business's (businesses.time_zone, from its country — docs/03 §2a).
 *  - server components: set per request by getSession() (React `cache` = one store per request);
 *  - the browser: set by CountryProvider from the session;
 *  - client components rendered on the server: pass `tz` (useTimeZone()) so server and browser print the same text,
 *    or React's hydration fails (error #418).
 * Platform screens with no business fall back to India.
 */
export const DEFAULT_TIME_ZONE = "Asia/Kolkata";
const requestZone = requestCache((): { tz: string | null } => ({ tz: null }));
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
/** 1,23,456.78 for rupees (Indian grouping), 123,456.78 for other currencies. */
export const num2 = (v: string | number | null | undefined) => nf(2, 2).format(Number(v ?? 0));
/** Whole/fractional quantity without forced decimals: 20 · 2.5 · 0.125 */
export const qty = (v: string | number | null | undefined) => nf(0, 3).format(Number(v ?? 0));
// Arabic / Hebrew letters (ر.س, د.إ): written right to left, so beside digits they swap sides unless kept apart
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
/**
 * The symbol as it can sit next to a number: a right-to-left one (ر.س) is wrapped in bidi isolation marks so
 * "ر.س 100.00" never turns into "100.00ر.س"; a symbol of letters (SAR, Rs, ر.س) or an Arabic sign (﷼) gets a non-breaking space.
 */
export function placeSymbol(amount: string, sym: string, placement: "before" | "after" = displayCurrency().placement) {
  if (!sym) return amount;
  const s = RTL.test(sym) ? `\u2068${sym}\u2069` : sym;
  const gap = [...sym].length > 1 || RTL.test(sym) ? "\u00a0" : "";
  return placement === "after" ? `${amount}${gap || "\u00a0"}${s}` : `${s}${gap}${amount}`;
}
/** An amount with the business's symbol, on the side Settings › Business says: ₹1,234.50 · ﷼ 1,234.50 · 1,234.50 € */
export const money = (v: string | number | null | undefined, sym?: string) => placeSymbol(num2(v), sym ?? displayCurrency().symbol);
/**
 * For text that can only carry plain ASCII (jsPDF's built-in fonts, thermal printers): "Rs. 1,23,456.00" for rupees,
 * "SAR 1,234.00" for any other currency whose symbol isn't plain ASCII ($ and the like are kept).
 */
export function asciiMoney(v: string | number | null | undefined) {
  const c = displayCurrency();
  const sym = c.code === "INR" ? "Rs." : /^[\x21-\x7e]+$/.test(c.symbol) ? c.symbol : c.code;
  const n = num2(v);
  return c.placement === "after" && sym !== "Rs." ? `${n} ${sym}` : `${sym}${sym.length > 1 ? " " : ""}${n}`;
}
// a calendar day ("2026-03-31", a `date` column) is not a moment: print it as it is, whatever the time zone
const dayOnly = (d: Date | string | number) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
export const fmtDate = (d: Date | string | number | null | undefined, tz?: string | null) => (d ? df("date", dayOnly(d) ? "UTC" : tz).format(toDate(d)) : "—");
export const fmtDateShort = (d: Date | string | number | null | undefined, tz?: string | null) => (d ? df("short", dayOnly(d) ? "UTC" : tz).format(toDate(d)) : "—");
export const fmtDateTime = (d: Date | string | number | null | undefined, tz?: string | null) => (d ? df("datetime", tz).format(toDate(d)) : "—");
export const fmtTime = (d: Date | string | number | null | undefined, tz?: string | null) => (d ? df("time", tz).format(toDate(d)) : "—");
/** How a sold item is named: "Broiler" for the core item, "Broiler - Alpha" for a variant / size (modules/products.md §Variants). */
export const itemName = (product: string, variation: string | null | undefined) => (variation && variation !== "DEFAULT" ? `${product} - ${variation}` : product);
