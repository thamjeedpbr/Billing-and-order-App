/**
 * Cached Intl formatters. In the Workers runtime every `new Intl.*Format` (and therefore every `toLocaleString`)
 * costs several ms of CPU — a 30-row grid was burning ~1 s. Build each formatter once and reuse.
 */
const cache = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();
function nf(min: number, max: number) { const k = `n${min}${max}`; let f = cache.get(k) as Intl.NumberFormat | undefined; if (!f) { f = new Intl.NumberFormat("en-IN", { minimumFractionDigits: min, maximumFractionDigits: max }); cache.set(k, f); } return f; }
function df(kind: "date" | "datetime" | "time" | "short") {
  let f = cache.get("d" + kind) as Intl.DateTimeFormat | undefined;
  if (!f) {
    // one fixed zone (the app's default, as businesses.time_zone): the server (UTC on the VPS) and the browser must print
    // the same text, or React's hydration fails (error #418) and re-renders the page in the browser
    const opts: Intl.DateTimeFormatOptions = kind === "date" ? { day: "2-digit", month: "2-digit", year: "numeric" } : kind === "short" ? { day: "2-digit", month: "short", year: "numeric" } : kind === "time" ? { hour: "2-digit", minute: "2-digit" } : { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" };
    f = new Intl.DateTimeFormat("en-IN", { ...opts, timeZone: "Asia/Kolkata" });
    cache.set("d" + kind, f);
  }
  return f;
}
const toDate = (d: Date | string | number) => (d instanceof Date ? d : new Date(d));
/** 1,23,456.78 (Indian grouping). */
export const num2 = (v: string | number | null | undefined) => nf(2, 2).format(Number(v ?? 0));
/** Whole/fractional quantity without forced decimals: 20 · 2.5 · 0.125 */
export const qty = (v: string | number | null | undefined) => nf(0, 3).format(Number(v ?? 0));
export const money = (v: string | number | null | undefined, sym = "₹") => `${sym}${num2(v)}`;
export const fmtDate = (d: Date | string | number | null | undefined) => (d ? df("date").format(toDate(d)) : "—");
export const fmtDateShort = (d: Date | string | number | null | undefined) => (d ? df("short").format(toDate(d)) : "—");
export const fmtDateTime = (d: Date | string | number | null | undefined) => (d ? df("datetime").format(toDate(d)) : "—");
export const fmtTime = (d: Date | string | number | null | undefined) => (d ? df("time").format(toDate(d)) : "—");
/** How a sold item is named: "Broiler" for the core item, "Broiler - Alpha" for a variant / size (modules/products.md §Variants). */
export const itemName = (product: string, variation: string | null | undefined) => (variation && variation !== "DEFAULT" ? `${product} - ${variation}` : product);
