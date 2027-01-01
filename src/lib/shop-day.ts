import { sql, type SQL } from "drizzle-orm";
import { dayStartOf } from "@/lib/dates";

/**
 * The shop's day in SQL (docs/43 §3.5, docs/06 §18). `h` = the hour it starts (`dayStartOf`, 0 = midnight): a bill made
 * at 1:30 am counts in the day before when the day starts at 4. Anything that must keep the calendar date (bill numbers,
 * tax returns, e-invoices, account books, month lock) does not use these, or passes 0.
 */
const hours = (h: number) => sql.raw(`interval '${Math.min(11, Math.max(0, Math.trunc(h) || 0))} hours'`);

/** The shop day a moment belongs to, as a `date`. */
export const shopDate = (col: SQL, tz: string, h: number): SQL => (h ? sql`((${col} - ${hours(h)}) at time zone ${tz})::date` : sql`(${col} at time zone ${tz})::date`);
/** The moment on the shop's clock, moved so its date is the shop day (for month / week buckets). */
export const shopClock = (col: SQL, tz: string, h: number): SQL => (h ? sql`((${col} - ${hours(h)}) at time zone ${tz})` : sql`(${col} at time zone ${tz})`);
/** When a shop day begins, as a timestamptz. `date` is a date expression; add 1 to it for the day's end. */
export const shopDayBegins = (date: SQL, tz: string, h: number): SQL => (h ? sql`((${date})::timestamp at time zone ${tz} + ${hours(h)})` : sql`((${date})::timestamp at time zone ${tz})`);
/** `col` inside the shop days from … to, both included. */
export const inShopDays = (col: SQL, from: string, to: string, tz: string, h: number): SQL =>
  sql`${col} >= ${shopDayBegins(sql`${from}::date`, tz, h)} and ${col} < ${shopDayBegins(sql`${to}::date + 1`, tz, h)}`;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A list's From / To (either may be empty or not a date: open on that side) as this business's shop days. */
export function shopDaysWhere(business: { timeZone?: string | null; settings?: unknown } | null | undefined, col: SQL, from?: string | null, to?: string | null): SQL {
  const tz = business?.timeZone ?? "Asia/Kolkata", h = dayStartOf(business), parts: SQL[] = [];
  if (from && DAY.test(from)) parts.push(sql`${col} >= ${shopDayBegins(sql`${from}::date`, tz, h)}`);
  if (to && DAY.test(to)) parts.push(sql`${col} < ${shopDayBegins(sql`${to}::date + 1`, tz, h)}`);
  return parts.length ? sql.join(parts, sql` and `) : sql`true`;
}
/** The shop day `col` belongs to, and today's, for this business. */
export function shopDayOf(business: { timeZone?: string | null; settings?: unknown } | null | undefined) {
  const tz = business?.timeZone ?? "Asia/Kolkata", h = dayStartOf(business);
  return { of: (col: SQL) => shopDate(col, tz, h), today: shopDate(sql`now()`, tz, h), clock: (col: SQL) => shopClock(col, tz, h), begins: (date: SQL) => shopDayBegins(date, tz, h) };
}
