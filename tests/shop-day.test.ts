import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { atLocalDate, dayStartNote, dayStartOf, localDay, presetRange, shopDay } from "@/lib/dates";
import { inShopDays, shopDate } from "@/lib/shop-day";
import { resolveRange } from "@/lib/reports/range";

/** The day starts at (docs/43 §3.5): a bill made at 1:30 am belongs to the day before when the shop's day starts at 4. */
const IST = "Asia/Kolkata";
const at = (local: string) => atLocalDate(local, IST);
afterEach(() => { vi.useRealTimers(); });

describe("the shop's day", () => {
  it("1:30 am is still yesterday until the day starts", () => {
    expect([shopDay(at("2027-01-02T01:30"), IST, 4), shopDay(at("2027-01-02T03:59"), IST, 4), shopDay(at("2027-01-02T04:00"), IST, 4)]).toEqual(["2027-01-01", "2027-01-01", "2027-01-02"]);
    expect(shopDay(at("2027-01-02T01:30"), IST, 0)).toBe("2027-01-02");
  });
  it("only a whole hour from midnight to 11 am counts", () => {
    expect([4, 11, 0, 12, -1, 4.5, "x", undefined].map((day_start) => dayStartOf({ settings: { day_start } }))).toEqual([4, 11, 0, 0, 0, 0, 0, 0]);
    expect([dayStartNote(4), dayStartNote(0)]).toEqual(["Day starts 4:00 am", ""]);
  });
  it("quick ranges in lists and reports follow it, over a month end too", () => {
    vi.useFakeTimers(); vi.setSystemTime(at("2027-02-01T02:00"));
    expect(presetRange("today", IST, 4)).toEqual({ from: "2027-01-31", to: "2027-01-31" });
    expect(presetRange("month", IST, 4)).toEqual({ from: "2027-01-01", to: "2027-01-31" });
    expect(resolveRange({}, IST, 4, "this_month", 4)).toMatchObject({ from: "2027-01-01", to: "2027-01-31" });
    expect(resolveRange({}, IST, 4, "yesterday", 4)).toMatchObject({ from: "2027-01-30", to: "2027-01-30" });
    expect(resolveRange({}, IST, 4, "today")).toMatchObject({ from: "2027-02-01", to: "2027-02-01" });
  });
  it("an entry dated another day, typed at night, stays on the day picked", () => {
    const night = at("2027-01-02T01:30"), picked = atLocalDate("2026-12-31", IST, night);
    expect([localDay(picked, IST), shopDay(picked, IST, 4)]).toEqual(["2026-12-31", "2026-12-31"]);
    expect(shopDay(atLocalDate("2027-01-02", IST, night), IST, 4)).toBe("2027-01-01"); // today's date at 1:30 am: this night's business
  });
  it("midnight writes the SQL it always did", () => {
    const text = (q: ReturnType<typeof sql>) => new PgDialect().sqlToQuery(q).sql;
    expect(text(shopDate(sql`x`, IST, 0))).toBe("(x at time zone $1)::date");
    expect(text(shopDate(sql`x`, IST, 4))).toContain("interval '4 hours'");
    expect(text(inShopDays(sql`x`, "2027-01-01", "2027-01-01", IST, 4)).match(/interval '4 hours'/g)).toHaveLength(2);
  });
});

/**
 * Every place that turns a moment into a day by hand. The shop's day comes from lib/shop-day.ts (or the report helpers in
 * lib/reports/sql.ts). These files keep the calendar date on purpose; a new one must use the helpers or be added with a reason.
 */
const CALENDAR: Record<string, string> = {
  "lib/shop-day.ts": "the helper itself", "lib/desktop/pc-backup-rules.ts": "backup times", "lib/db/log-migrate.ts": "log partitions", "lib/sync/report.ts": "sync health",
  "lib/services/investment-reports.ts": "investor accounts", "lib/services/repair-claims.ts": "warranty dates", "lib/services/account-statement.ts": "account books", "lib/services/sale-merge.ts": "the date on the bill",
  "lib/services/sale-merge-post.ts": "the date on the bill", "lib/services/sales-orders.ts": "the queue display, which shifts by day_start itself", "lib/services/rental-queries.ts": "rental days", "lib/services/rental-reports.ts": "rental days",
  "lib/services/platform.ts": "our own admin", "lib/services/platform-overview.ts": "our own admin", "lib/services/used-devices-reports.ts": "margin-scheme tax", "lib/services/used-devices.ts": "the date on the bill",
  "lib/services/repair-crm.ts": "follow-up dates", "lib/services/repair.ts": "promised and warranty dates", "lib/services/reports/repair.ts": "promised and warranty dates", "lib/services/feedback.ts": "follow-up dates",
  "lib/services/zatca-monitor.ts": "tax office", "lib/services/zatca-archive.ts": "tax office", "lib/services/zatca-watch.ts": "tax office", "lib/services/reports/gstr.ts": "tax office",
  "lib/services/fixed-assets.ts": "account books", "lib/services/ledger.ts": "account books", "lib/services/accounts.ts": "account books", "lib/services/gl.ts": "account books", "lib/services/chart-ledger-post.ts": "account books", "lib/services/money.ts": "vouchers by their date",
  "lib/services/reports/sales.ts": "a placeholder groupExprs replaces", "lib/services/reports/purchases.ts": "a placeholder groupExprs replaces", "lib/services/stock.ts": "warranty dates", "lib/services/commissions.ts": "entries by their date", "lib/services/whatsapp.ts": "message limits", "lib/services/dashboard.ts": "how many days a bill is late",
  "lib/services/reports/kitchen.ts": "the hour of the day", "lib/services/reports/performance.ts": "how many days a bill is late", "lib/services/reports/contacts.ts": "how many days a bill is late", "lib/services/reports/stock.ts": "age and expiry of stock",
};
it("a new place that works out a day uses the shop's day, or says why not", { timeout: 30_000 }, () => { // reads every source file
  const src = path.resolve(__dirname, "../src"), found: string[] = [];
  const walk = (dir: string) => { for (const f of readdirSync(dir)) { const p = path.join(dir, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f) && /\bat time zone\b/i.test(readFileSync(p, "utf8"))) found.push(path.relative(src, p)); } };
  walk(src);
  expect(found.filter((f) => !CALENDAR[f])).toEqual([]);
});
