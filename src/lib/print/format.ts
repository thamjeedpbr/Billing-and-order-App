/**
 * Number and date formatting for print templates, from the document's own locale (lib/print/doc.ts PrintLocale) —
 * never the request's display defaults, so a print reads the same wherever it is rendered (server, desktop, tablet).
 * Lakh grouping (1,23,456.78) only for currencies counted that way, as lib/format.ts does on screens. Dates use the
 * "01 Dec 2026, 10:42 am" shape the bills always printed (en-IN date pattern; it carries no country rule).
 * Formatters are cached: each new Intl.*Format costs several ms on Workers.
 */
import type { PrintLocale } from "./doc";
import { placeSymbol } from "@/lib/format";

const LAKH = new Set(["INR", "PKR", "NPR", "BDT"]);
const cache = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();

function nf(loc: string, min: number, max: number) {
  const k = `n${loc}${min}${max}`;
  let f = cache.get(k) as Intl.NumberFormat | undefined;
  if (!f) { f = new Intl.NumberFormat(loc, { minimumFractionDigits: min, maximumFractionDigits: max }); cache.set(k, f); }
  return f;
}
function dtf(tz: string, kind: "day" | "datetime") {
  const k = `d${tz}${kind}`;
  let f = cache.get(k) as Intl.DateTimeFormat | undefined;
  if (!f) {
    const opts: Intl.DateTimeFormatOptions = kind === "day" ? { day: "2-digit", month: "short", year: "numeric" } : { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" };
    try { f = new Intl.DateTimeFormat("en-IN", { ...opts, timeZone: tz }); } catch { f = new Intl.DateTimeFormat("en-IN", { ...opts, timeZone: "UTC" }); }
    cache.set(k, f);
  }
  return f;
}

export type PrintFormat = ReturnType<typeof printFormat>;

export function printFormat(locale: PrintLocale) {
  const loc = LAKH.has(locale.currency.toUpperCase()) ? "en-IN" : "en-US";
  const n2 = (v: string | number | null | undefined) => nf(loc, 2, 2).format(Number(v ?? 0));
  const q = (v: string | number | null | undefined) => nf(loc, 0, 3).format(Number(v ?? 0));
  /** ₹1,234.50 · ﷼ 1,234.50 · 1,234.50 € — an Arabic symbol kept apart from the digits (lib/format.ts placeSymbol) */
  const money = (v: string | number | null | undefined) => placeSymbol(n2(v), locale.symbol, locale.placement);
  /** a whole day stored as yyyy-mm-dd prints as that day, not shifted by the zone */
  const day = (d: Date | string) => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? dtf("UTC", "day").format(new Date(`${d}T12:00:00Z`)) : dtf(locale.timeZone, "day").format(new Date(d)));
  const dateTime = (d: Date | string) => dtf(locale.timeZone, "datetime").format(new Date(d));
  return { n2, q, money, day, dateTime };
}
