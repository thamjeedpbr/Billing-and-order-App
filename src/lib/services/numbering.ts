import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { AppError } from "@/lib/errors";

const DEFAULT_SEQUENCES: Record<string, { prefix: string; pattern: string; seqPadding: number; resetPeriod: string }> = {
  sale: { prefix: "INV-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  sales_order: { prefix: "SO-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  purchase: { prefix: "PUR-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  sale_return: { prefix: "CN-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  purchase_return: { prefix: "DN-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  // docs/36 Phase B: debit note to a customer (a sale with sub_type debit) — DN- is the supplier's debit note
  sale_debit: { prefix: "DBN-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  // docs/36 Phase B2: advance tax invoice (ZATCA 386) for money taken ahead of a bill
  advance: { prefix: "ADV-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  stock_adjustment: { prefix: "ADJ-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  stock_transfer: { prefix: "TR-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  production: { prefix: "PR-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  // modules/production-planning.md
  production_plan: { prefix: "PLN-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  receipt_voucher: { prefix: "RV-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  journal: { prefix: "JV-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  payment_voucher: { prefix: "PV-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  expense: { prefix: "EXP-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  token: { prefix: "", pattern: "{seq}", seqPadding: 3, resetPeriod: "daily" },
  // docs/25
  repair: { prefix: "JOB-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  used_buy: { prefix: "UD-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  rental: { prefix: "RENT-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  investment: { prefix: "IVT-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" },
  // the shop's own generated barcodes (services/labels.ts): a plain running number that never resets
  barcode: { prefix: "", pattern: "{seq}", seqPadding: 10, resetPeriod: "never" },
  // docs/32 — employee code of a staff member in HR (EMP-0001), never resets
  staff: { prefix: "EMP-", pattern: "{prefix}{seq}", seqPadding: 4, resetPeriod: "never" },
  payroll: { prefix: "PR-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 3, resetPeriod: "fy" },
  // docs/32 H4 — final settlement when someone leaves
  settlement: { prefix: "FS-", pattern: "{prefix}{fyy}-{seq}", seqPadding: 3, resetPeriod: "fy" },
};

/**
 * A new series (docs/18 §3): on the website INV-26-0001; on a PC (node S1, S2…) the node's code goes in, INV-26-S1-0001,
 * so bills made on two machines while apart can never share a number. "26" = the financial year it starts in (2026-27).
 * Short on purpose: GST allows at most 16 characters in an invoice number.
 */
export function seriesFor(docType: string, node?: string | null) {
  const d = DEFAULT_SEQUENCES[docType] ?? { prefix: `${docType.toUpperCase().slice(0, 3)}-`, pattern: "{prefix}{fyy}-{seq}", seqPadding: 4, resetPeriod: "fy" };
  return node && node !== "W" && docType !== "token" && docType !== "barcode" ? { ...d, pattern: `{prefix}{fyy}-${node}-{seq}` } : d;
}

/**
 * docs/03 §8 + docs/06 §9 — race-safe document numbers.
 * Call INSIDE the document's DB transaction. Locks the sequence row, handles period reset, returns the formatted number.
 * Pattern tokens: {prefix} {yyyy} {yy} {mm} {dd} {fy} (2026-27) {fy2} (26-27) {fyy} (26 — the year the FY starts) {seq}
 */
/**
 * What a shop turned off in Super admin (docs/19 §14) can still make: whatever empties it and closes its books — returns,
 * transfers, stock counts, wages. Everything else with a number (bills, orders, purchases, jobs, rentals, tokens…) stops
 * here, the one place all of it passes, whichever screen, tablet or connector it came from.
 */
const CLOSING_DOWN = new Set(["sale_return", "purchase_return", "sale_debit", "stock_adjustment", "stock_transfer", "journal", "receipt_voucher", "payment_voucher", "payroll", "settlement", "staff", "barcode"]);
export const SHOP_OFF = "This shop is turned off, so nothing new can be made in it. Contact us to turn it on again.";
export async function assertShopOn(tx: Db, businessId: number, locationId: number | null | undefined) {
  if (locationId == null) return;
  const [l] = await tx.execute<{ off: boolean }>(sql`select switched_off as off from locations where id = ${locationId} and business_id = ${businessId}`);
  if (l?.off) throw new AppError(SHOP_OFF, "locationId");
}

/** Calendar parts of an instant on the business's clock (Workers run in UTC: a "daily" token must reset at local midnight, not 05:30 IST). */
export function localParts(at: Date, timeZone: string) {
  let parts: Intl.DateTimeFormatPart[];
  try { parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at); }
  catch { parts = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at); }
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

export async function nextNumber(tx: Db, opts: { businessId: number; locationId?: number | null; docType: string; now?: Date; fyStartMonth?: number; timeZone?: string }): Promise<string> {
  if (!CLOSING_DOWN.has(opts.docType)) await assertShopOn(tx, opts.businessId, opts.locationId);
  const now = opts.now ?? new Date();
  const [biz] = opts.timeZone && opts.fyStartMonth ? [] : await tx.execute<{ time_zone: string; fy_start_month: number | null }>(sql`select time_zone, fy_start_month from businesses where id = ${opts.businessId}`);
  const local = localParts(now, opts.timeZone ?? biz?.time_zone ?? "Asia/Kolkata");
  let rows = await tx.execute<{ id: number; prefix: string; pattern: string; seq_padding: number; next_number: number; reset_period: string; last_reset_key: string | null }>(sql`
    select id, prefix, pattern, seq_padding, next_number, reset_period, last_reset_key
    from number_sequences
    where business_id = ${opts.businessId} and doc_type = ${opts.docType}
      and (location_id = ${opts.locationId ?? null} or location_id is null)
    order by location_id nulls last, is_default desc
    limit 1 for update`);

  if (!rows[0]) {
    // first number of this kind here: a PC (synced or not) gets its own series with its node code. The series is
    // business-wide (location null): numbers are unique per business, so two locations each starting their own
    // "RENT-26-0001" series would clash. A per-location series is still used when one is set up (other prefix).
    const [nd] = await tx.execute<{ n: string | null }>(sql`select sync_node() as n`);
    const def = seriesFor(opts.docType, nd?.n);
    await tx.execute(sql`
      insert into number_sequences (business_id, location_id, doc_type, name, prefix, pattern, seq_padding, next_number, reset_period, is_default)
      values (${opts.businessId}, null, ${opts.docType}, ${opts.docType}, ${def.prefix}, ${def.pattern}, ${def.seqPadding}, 1, ${def.resetPeriod}, true)
      on conflict do nothing
    `);
    rows = await tx.execute<{ id: number; prefix: string; pattern: string; seq_padding: number; next_number: number; reset_period: string; last_reset_key: string | null }>(sql`
      select id, prefix, pattern, seq_padding, next_number, reset_period, last_reset_key
      from number_sequences
      where business_id = ${opts.businessId} and doc_type = ${opts.docType}
        and (location_id = ${opts.locationId ?? null} or location_id is null)
      order by location_id nulls last, is_default desc
      limit 1 for update`);
  }

  const seq = rows[0];
  if (!seq) throw new Error(`No number sequence for ${opts.docType}`);

  const fyStart = opts.fyStartMonth ?? biz?.fy_start_month ?? 4;
  const resetKey = resetKeyOf(seq.reset_period, local, fyStart);

  let n = seq.next_number;
  if (seq.reset_period !== "never" && seq.last_reset_key !== resetKey) n = 1;
  await tx.execute(sql`update number_sequences set next_number = ${n + 1}, last_reset_key = ${resetKey} where id = ${seq.id}`);

  return formatNumber(seq, local, fyStart, n);
}

/**
 * Holds a document type's numbers until the transaction ends, without taking one: for work that must lock stock before it
 * knows whether it needs a number. Everything else takes its number first and then the stock; the other way round,
 * two of them at once can wait for each other for ever.
 */
export async function holdNumbers(tx: Db, opts: { businessId: number; locationId: number | null; docType: string }) {
  await tx.execute(sql`select id from number_sequences where business_id = ${opts.businessId} and doc_type = ${opts.docType}
    and (location_id = ${opts.locationId} or location_id is null) order by location_id nulls last, is_default desc limit 1 for update`);
}

type Local = ReturnType<typeof localParts>;
function periodOf(local: Local, fyStart: number) {
  const yyyy = String(local.year); const yy = yyyy.slice(2);
  const mm = String(local.month).padStart(2, "0"); const dd = String(local.day).padStart(2, "0");
  const fyYear = local.month >= fyStart ? local.year : local.year - 1;
  return { yyyy, yy, mm, dd, fyYear, fy: `${fyYear}-${String(fyYear + 1).slice(2)}` };
}
/** The key a sequence restarts on: the period the date falls in ("" = never restarts). */
function resetKeyOf(period: string, local: Local, fyStart: number) {
  const p = periodOf(local, fyStart);
  return ({ never: "", yearly: p.yyyy, fy: p.fy, monthly: `${p.yyyy}${p.mm}`, daily: `${p.yyyy}${p.mm}${p.dd}` } as Record<string, string>)[period] ?? "";
}
function formatNumber(seq: { prefix: string; pattern: string; seq_padding: number }, local: Local, fyStart: number, n: number) {
  const p = periodOf(local, fyStart);
  return seq.pattern
    .replace("{prefix}", seq.prefix).replace("{yyyy}", p.yyyy).replace("{yy}", p.yy).replace("{mm}", p.mm).replace("{dd}", p.dd)
    .replace("{fy2}", `${String(p.fyYear).slice(2)}-${String(p.fyYear + 1).slice(2)}`) // 26-27 (older desktop series INV/26-27/S1/0001)
    .replace("{fyy}", String(p.fyYear).slice(2))
    .replace("{fy}", p.fy).replace("{seq}", String(n).padStart(seq.seq_padding, "0"));
}

/**
 * Number for a voucher whose number is unique across the business (journals JV-, receipt / payment vouchers RV- / PV-):
 * one business-wide sequence, and a number already taken (e.g. by an older per-branch sequence) is skipped.
 * `at` is the voucher's own date (review L6): its year / FY goes into the number. A date in the period the series is
 * counting now (or a series that never restarts) takes the next number as usual. A date in an earlier period takes
 * the first free number of that period's series and leaves the live counter alone — moving the counter's reset key
 * back would restart this period's numbers.
 */
export async function nextUniqueNumber(tx: Db, opts: { businessId: number; docType: string; now?: Date; at?: Date; fyStartMonth?: number; timeZone?: string }, taken: (docNo: string) => Promise<boolean>) {
  const at = opts.at ?? opts.now;
  if (at) {
    const [biz] = await tx.execute<{ time_zone: string; fy_start_month: number | null }>(sql`select time_zone, fy_start_month from businesses where id = ${opts.businessId}`);
    const tz = opts.timeZone ?? biz?.time_zone ?? "Asia/Kolkata", fyStart = opts.fyStartMonth ?? biz?.fy_start_month ?? 4;
    const [seq] = await tx.execute<{ prefix: string; pattern: string; seq_padding: number; reset_period: string }>(sql`
      select prefix, pattern, seq_padding, reset_period from number_sequences
       where business_id = ${opts.businessId} and doc_type = ${opts.docType} and location_id is null order by is_default desc limit 1`);
    const atLocal = localParts(at, tz);
    if (seq && seq.reset_period !== "never" && resetKeyOf(seq.reset_period, atLocal, fyStart) !== resetKeyOf(seq.reset_period, localParts(new Date(), tz), fyStart)) {
      // an earlier period: numbers there run 1, 2, 3… — gallop to a free one, then narrow to the first free
      const fmt = (n: number) => formatNumber(seq, atLocal, fyStart, n);
      let lo = 0, hi = 1;
      while (await taken(fmt(hi))) { lo = hi; hi *= 2; if (hi > 1_000_000) throw new Error(`No free number for ${opts.docType}`); }
      while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if (await taken(fmt(mid))) lo = mid; else hi = mid; }
      return fmt(hi);
    }
  }
  for (let i = 0; i < 100; i++) {
    const n = await nextNumber(tx, { ...opts, now: at, locationId: null });
    if (!(await taken(n))) return n;
  }
  throw new Error(`No free number for ${opts.docType}`);
}
