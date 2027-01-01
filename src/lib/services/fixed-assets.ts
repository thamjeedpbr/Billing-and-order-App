import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { AppError, businessClosed } from "@/lib/errors";
import { assertServerSession, type Session } from "@/lib/auth/session";
import { isDesktop } from "@/lib/runtime";
import { desktopLicencePayload } from "@/lib/desktop/licence-state";
import { localDay } from "@/lib/dates";
import { fmtDate } from "@/lib/format";
import { logEvent } from "@/lib/db/log";
import { leftToCharge, monthEnd, monthOf, monthsDue, nextMonth, type DepreciationMethod, type DepreciationPlan, type MonthCharge } from "@/lib/accounts/depreciation";
import { ledgerBalances } from "./gl";
import { insertJournalTx } from "./journal-post";
import type { Tx } from "./stock";

/**
 * Fixed assets and their depreciation (modules/accounting.md §Fixed assets). The books stay journals: one journal per
 * month, Dr Depreciation, Cr each asset's ledger; depreciation_entries says which month of which asset each row is.
 */
const SYNCED = ["hub_sync", "per_pc"];

/**
 * Only one node posts, or two would charge the same month: the website for every business it has, a PC only when it works
 * offline on its own (its licence has no cloud sync setup; docs/18 §0).
 */
export async function postsDepreciationHere(): Promise<boolean> {
  if (!isDesktop()) return true;
  if (process.env.DESKTOP_SETUP === "direct") return false; // on the business's own database: the website's job does it
  if (process.env.DESKTOP_LICENCE_FILE) { const p = await desktopLicencePayload(); return !!p && !p.setups.some((x) => SYNCED.includes(x)); }
  return !process.env.DESKTOP_DEVICE_TOKEN; // development: no licence
}

type Asset = typeof s.fixedAssets.$inferSelect;
const planOf = (a: Asset): DepreciationPlan => ({ cost: a.cost, method: a.method as DepreciationMethod | null, inUseFrom: a.inUseFrom, lifeYears: a.lifeYears, yearlyRate: a.yearlyRate, scrapValue: a.scrapValue, openingDepreciation: a.openingDepreciation, openingUpto: a.openingUpto });

async function booksOf(tx: Tx, businessId: number) {
  const [b] = await tx.select({ tz: s.businesses.timeZone, fy: s.businesses.fyStartMonth, until: s.businesses.booksLockedUntil }).from(s.businesses).where(eq(s.businesses.id, businessId));
  return { tz: b?.tz ?? "Asia/Kolkata", fy: b?.fy ?? 4, until: b?.until ?? null };
}
/** One posting run at a time per business: an edit, a cancel and the nightly job never charge a month twice. */
const lockAssets = (tx: Tx, businessId: number) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('fixed_assets'), ${businessId}::int)`);

async function entriesOf(tx: Tx, businessId: number, assetId?: number) {
  const rows = await tx.select({ id: s.depreciationEntries.id, assetId: s.depreciationEntries.assetId, month: s.depreciationEntries.month, amount: s.depreciationEntries.amount }).from(s.depreciationEntries)
    .where(and(eq(s.depreciationEntries.businessId, businessId), isNull(s.depreciationEntries.reversalJournalId), assetId ? eq(s.depreciationEntries.assetId, assetId) : undefined)).orderBy(s.depreciationEntries.month);
  const by = new Map<number, Array<MonthCharge & { id: number }>>();
  for (const r of rows) by.set(r.assetId, [...(by.get(r.assetId) ?? []), { id: r.id, month: monthOf(r.month), amount: r.amount }]);
  return by;
}

/**
 * The list follows the purchases: a cancelled one takes its asset off, an edited one changes its price and type.
 * `add` also lists purchases that have no row yet (bought before this existed, or on a PC with an older app). Only the
 * purchase just saved, or the node that posts, may add: a synced PC adding a blank row could put it over the one set up
 * on the website. The row takes the document's uid, so both sides make the same row.
 */
export async function followPurchasesTx(tx: Tx, businessId: number, opts: { documentId?: number; add: boolean }) {
  const { tz } = await booksOf(tx, businessId);
  const only = opts.documentId ? sql`and d.id = ${opts.documentId}` : sql``;
  const day = sql`(d.doc_date at time zone ${tz})::date`;
  const posted = sql`exists (select 1 from depreciation_entries e where e.asset_id = f.id and e.reversal_journal_id is null)`;
  await tx.execute(sql`update fixed_assets f set deleted_at = now(), updated_at = now() from documents d
    where d.id = f.document_id and f.business_id = ${businessId} and f.deleted_at is null and d.status = 'cancelled' ${only}`);
  // the type stays while depreciation is posted on it; the first day follows the bill until a method is chosen
  await tx.execute(sql`update fixed_assets f set cost = d.grand_total - d.tax_amount, ledger_id = case when ${posted} then f.ledger_id else d.asset_ledger_id end,
      in_use_from = case when f.method is null then ${day} else f.in_use_from end, updated_at = now()
    from documents d where d.id = f.document_id and f.business_id = ${businessId} and f.deleted_at is null and d.status = 'final' and d.asset_ledger_id is not null and d.grand_total > d.tax_amount ${only}
      and (f.cost <> d.grand_total - d.tax_amount or (f.ledger_id <> d.asset_ledger_id and not ${posted}) or (f.method is null and f.in_use_from <> ${day}))`);
  if (opts.add) await tx.execute(sql`insert into fixed_assets (uid, business_id, document_id, ledger_id, name, cost, in_use_from, created_by)
    select d.uid, d.business_id, d.id, d.asset_ledger_id, coalesce(nullif(left(trim(split_part(coalesce(d.notes, ''), chr(10), 1)), 80), ''), l.name), d.grand_total - d.tax_amount, ${day}, d.created_by
      from documents d join ledgers l on l.id = d.asset_ledger_id
     where d.business_id = ${businessId} and d.type = 'expense' and d.status = 'final' and d.grand_total > d.tax_amount ${only}
       and not exists (select 1 from fixed_assets f where f.document_id = d.id)
    on conflict do nothing`);
}

/** The purchase is being changed: what is charged already has to stay true. Call before saving the change. */
export async function assertPurchaseChange(tx: Tx, businessId: number, documentId: number, next: { ledgerId: number; cost: Decimal; day: string }) {
  await lockAssets(tx, businessId);
  const [a] = await tx.select().from(s.fixedAssets).where(and(eq(s.fixedAssets.businessId, businessId), eq(s.fixedAssets.documentId, documentId), isNull(s.fixedAssets.deletedAt)));
  if (!a) return;
  if (a.method != null && next.day > a.inUseFrom) throw new AppError(`This asset is in use from ${fmtDate(a.inUseFrom)} (Accounts › Fixed assets), so it can't be bought later`, "docDate");
  const posted = (await entriesOf(tx, businessId, a.id)).get(a.id) ?? [];
  if (posted.length && a.ledgerId !== next.ledgerId) throw new AppError("Depreciation is already posted on this asset, so its type can't be changed. Cancel it and enter it again.", "assetLedgerId");
  if (a.method != null && leftToCharge({ ...planOf(a), cost: next.cost }, posted).lt(0)) throw new AppError("The price can't be less than the depreciation already posted and the value at the end", "amount");
}

/** The day a correction goes on: the month's own last day, or today when that month is locked since. */
function openDay(day: string, books: { tz: string; until: string | null }) {
  const today = localDay(new Date(), books.tz);
  const d = day > today || (books.until && day <= books.until) ? today : day;
  return books.until && d <= books.until ? null : d;
}

/** Take back an asset's posted depreciation: a reversing journal per month, on that month's own last day. */
async function takeBackTx(tx: Tx, a: Asset, posted: Array<MonthCharge & { id: number }>, books: Awaited<ReturnType<typeof booksOf>>, opts: { userId: number; ownMonths?: boolean }) {
  for (const e of posted) {
    const end = monthEnd(e.month);
    if (opts.ownMonths && books.until && end <= books.until) throw new AppError(`Books are locked up to ${fmtDate(books.until)} and depreciation is posted in them, so it can't be worked out again. Unlock the period in Accounts first.`);
    const day = openDay(end, books);
    if (!day) throw new AppError(`Books are locked up to ${fmtDate(books.until!)}. Unlock the period in Accounts first.`);
    const j = await insertJournalTx(tx, { businessId: a.businessId, userId: opts.userId, date: day, tz: books.tz, fyStartMonth: books.fy, locationId: null, narration: `Depreciation taken back, ${monthName(e.month)}`,
      rows: [{ drKey: `ledger:${a.ledgerId}`, crKey: "sys:depreciation", amount: e.amount, narration: a.name }] });
    await tx.update(s.depreciationEntries).set({ reversalJournalId: j.id, updatedAt: new Date() }).where(eq(s.depreciationEntries.id, e.id));
  }
}
export const monthName = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * Post every finished month still owed (Dr Depreciation, Cr the asset), one journal a month, and take back what was
 * posted on assets since removed. Does nothing on a node that doesn't post. Safe to run any time, any number of times.
 */
export async function postDepreciationTx(tx: Tx, businessId: number, now = new Date()): Promise<{ months: number }> {
  if (!(await postsDepreciationHere())) return { months: 0 };
  await lockAssets(tx, businessId);
  await followPurchasesTx(tx, businessId, { add: true });
  const assets = await tx.select().from(s.fixedAssets).where(eq(s.fixedAssets.businessId, businessId)).orderBy(s.fixedAssets.id);
  if (!assets.length) return { months: 0 };
  const books = await booksOf(tx, businessId);
  const entries = await entriesOf(tx, businessId);
  const upTo = nextMonth(monthOf(localDay(now, books.tz)), -1);
  const byMonth = new Map<string, Array<{ a: Asset; amount: string }>>();
  for (const a of assets) {
    const posted = entries.get(a.id) ?? [];
    if (a.deletedAt) {
      // today locked too: the next run after it is unlocked takes it back
      if (posted.length && openDay(monthEnd(posted[0]!.month), books)) await takeBackTx(tx, a, posted, books, { userId: a.createdBy });
      continue;
    }
    for (const d of monthsDue(planOf(a), posted, { upTo, fyStartMonth: books.fy, lockedUntil: books.until }).due) byMonth.set(d.month, [...(byMonth.get(d.month) ?? []), { a, amount: d.amount }]);
  }
  for (const [month, rows] of [...byMonth].sort(([x], [y]) => (x < y ? -1 : 1))) {
    const j = await insertJournalTx(tx, { businessId, userId: rows[0]!.a.createdBy, date: monthEnd(month), tz: books.tz, fyStartMonth: books.fy, locationId: null, narration: `Depreciation, ${monthName(month)}`,
      rows: rows.map((r) => ({ drKey: "sys:depreciation", crKey: `ledger:${r.a.ledgerId}`, amount: r.amount, narration: r.a.name })) });
    await tx.insert(s.depreciationEntries).values(rows.map((r) => ({ businessId, assetId: r.a.id, month: `${month}-01`, amount: r.amount, journalId: j.id })));
  }
  return { months: byMonth.size };
}

// ------------------------------------------------------------------ the form

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date");
const blank = (v: unknown) => (v === "" || v == null ? null : v);
const optNum = (max: number, msg: string) => z.preprocess(blank, z.coerce.number({ message: "Enter a number" }).gt(0, msg).max(max, msg).nullable()).default(null);
const optMoney = z.preprocess((v) => blank(v) ?? 0, z.coerce.number({ message: "Enter an amount" }).min(0, "Enter a positive amount")).default(0);
export const assetSchema = z.object({
  id: z.preprocess(blank, z.coerce.number().int().nullable()).default(null),
  name: z.string().trim().min(1, "Enter a name").max(80),
  /** only for an older asset; one bought in the app takes these from its bill */
  ledgerId: z.preprocess(blank, z.coerce.number().int().nullable()).default(null),
  cost: z.preprocess(blank, z.coerce.number({ message: "Enter an amount" }).gt(0, "Enter the price").nullable()).default(null),
  inUseFrom: DAY,
  method: z.enum(["straight", "reducing", "none"], { message: "Pick how it loses value" }),
  lifeYears: optNum(100, "Between 0 and 100 years"), yearlyRate: optNum(100, "Between 0 and 100%"),
  scrapValue: optMoney, openingDepreciation: optMoney,
  openingUpto: z.preprocess(blank, DAY.nullable()).default(null),
  /** take back what is posted and work it out again with these figures (a wrong entry); else they apply from the next month */
  restart: z.boolean().default(false),
});
export type AssetInput = z.infer<typeof assetSchema>;

export async function saveAssetTx(tx: Tx, session: Session, input: AssetInput) {
  const bid = session.business!.id;
  await lockAssets(tx, bid);
  const books = await booksOf(tx, bid);
  const today = localDay(new Date(), books.tz);
  const [cur] = input.id ? await tx.select().from(s.fixedAssets).where(and(eq(s.fixedAssets.id, input.id), eq(s.fixedAssets.businessId, bid), isNull(s.fixedAssets.deletedAt))).for("update") : [];
  if (input.id && !cur) throw new AppError("Asset not found");
  const bought = cur?.documentId != null;
  const ledgerId = bought ? cur.ledgerId : input.ledgerId, cost = bought ? new Decimal(cur.cost) : input.cost == null ? null : new Decimal(input.cost);
  if (cost == null) throw new AppError("Enter the price", "cost");
  if (ledgerId == null) throw new AppError("Pick the asset type", "ledgerId");
  const [l] = await tx.select({ group: s.ledgers.groupKey }).from(s.ledgers).where(and(eq(s.ledgers.id, ledgerId), eq(s.ledgers.businessId, bid), isNull(s.ledgers.deletedAt))).for("share");
  if (l?.group !== "fixed_assets") throw new AppError("Pick an asset type from Fixed Assets", "ledgerId");
  if (input.inUseFrom > today) throw new AppError("This day hasn't come yet", "inUseFrom");
  if (bought) {
    const [d] = await tx.select({ at: s.documents.docDate }).from(s.documents).where(eq(s.documents.id, cur.documentId!));
    if (d && input.inUseFrom < localDay(d.at, books.tz)) throw new AppError(`It was bought on ${fmtDate(localDay(d.at, books.tz))}`, "inUseFrom");
  }
  if (input.method === "straight" && input.lifeYears == null) throw new AppError("Enter the years of use", "lifeYears");
  if (input.method === "reducing" && input.yearlyRate == null) throw new AppError("Enter the % a year", "yearlyRate");
  const opening = bought ? new Decimal(0) : new Decimal(input.openingDepreciation);
  if (opening.gt(0) && !input.openingUpto) throw new AppError("Enter the day it was charged up to", "openingUpto");
  const upto = bought ? null : input.openingUpto;
  if (upto && upto < input.inUseFrom) throw new AppError("This is before it was in use", "openingUpto");
  if (upto && upto > today) throw new AppError("This day hasn't come yet", "openingUpto");
  const values = { name: input.name, ledgerId, cost: cost.toFixed(4), inUseFrom: input.inUseFrom, method: input.method,
    lifeYears: input.method === "straight" ? new Decimal(input.lifeYears!).toFixed(2) : null, yearlyRate: input.method === "reducing" ? new Decimal(input.yearlyRate!).toFixed(4) : null,
    scrapValue: input.method === "none" ? "0" : new Decimal(input.scrapValue).toFixed(4), openingDepreciation: opening.toFixed(4), openingUpto: upto };
  const plan: DepreciationPlan = { ...values };
  let posted = cur ? (await entriesOf(tx, bid, cur.id)).get(cur.id) ?? [] : [];
  if (cur && posted.length && input.restart) {
    if (!(await postsDepreciationHere())) throw new AppError("Depreciation for this business is posted by the website. Change it there to work it out again.");
    await takeBackTx(tx, cur, posted, books, { userId: session.user.id, ownMonths: true });
    posted = [];
  }
  if (posted.length) {
    if (cur!.ledgerId !== ledgerId) throw new AppError("Depreciation is posted on this type already. Tick “Work it out again from the start” to change it.", "ledgerId");
    if (cur!.inUseFrom !== input.inUseFrom || cur!.openingUpto !== upto || !new Decimal(cur!.openingDepreciation).eq(opening)) throw new AppError("Months are posted from this day already. Tick “Work it out again from the start” to change it.", cur!.inUseFrom !== input.inUseFrom ? "inUseFrom" : "openingDepreciation");
  }
  if (leftToCharge(plan, posted).lt(0)) throw new AppError("The value at the end and the depreciation so far come to more than the price", "scrapValue");
  let id: number;
  if (cur) { id = cur.id; await tx.update(s.fixedAssets).set({ ...values, updatedAt: new Date() }).where(eq(s.fixedAssets.id, cur.id)); }
  else id = (await tx.insert(s.fixedAssets).values({ businessId: bid, ...values, createdBy: session.user.id }).returning({ id: s.fixedAssets.id }))[0]!.id;
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "fixed_asset", entityId: id, action: cur ? "updated" : "created",
    changes: { ...values, ...(input.restart ? { restarted: true } : {}), ...(cur ? { was: { name: cur.name, cost: cur.cost, method: cur.method, lifeYears: cur.lifeYears, yearlyRate: cur.yearlyRate, scrapValue: cur.scrapValue, inUseFrom: cur.inUseFrom } } : {}) } });
  await postDepreciationTx(tx, bid);
  return { id };
}

/** Take an older asset off the list (entered by mistake), with the depreciation posted for it. */
export async function removeAssetTx(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  await lockAssets(tx, bid);
  const [a] = await tx.select().from(s.fixedAssets).where(and(eq(s.fixedAssets.id, id), eq(s.fixedAssets.businessId, bid), isNull(s.fixedAssets.deletedAt))).for("update");
  if (!a) throw new AppError("Asset not found");
  if (a.documentId != null) throw new AppError("This asset was bought in Expenses. Cancel that entry to take it off.");
  await tx.update(s.fixedAssets).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(s.fixedAssets.id, id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "fixed_asset", entityId: id, action: "deleted", changes: { name: a.name, cost: a.cost } });
  await postDepreciationTx(tx, bid);
  return { id };
}

// ------------------------------------------------------------------ the list

export type AssetRow = {
  id: number; documentId: number | null; docNo: string | null; name: string; ledgerId: number; type: string; inUseFrom: string; boughtOn: string;
  method: DepreciationMethod | null; lifeYears: string | null; yearlyRate: string | null; scrapValue: string; openingDepreciation: string; openingUpto: string | null;
  cost: string; soFar: string; value: string; thisMonth: string; posted: MonthCharge[];
};

export async function fixedAssets(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const here = await postsDepreciationHere();
  // a company closed for a move takes no writes: the list still opens
  if (here) await db.transaction(async (tx) => { await lockAssets(tx, bid); await followPurchasesTx(tx, bid, { add: true }); }).catch((e) => { if (!businessClosed(e)) throw e; });
  const books = await booksOf(db as unknown as Tx, bid);
  const month = monthOf(localDay(new Date(), books.tz)), upTo = nextMonth(month, -1);
  const [rows, entries, types] = await Promise.all([
    db.select({ a: s.fixedAssets, type: s.ledgers.name, docNo: s.documents.docNo, at: s.documents.docDate }).from(s.fixedAssets).innerJoin(s.ledgers, eq(s.ledgers.id, s.fixedAssets.ledgerId)).leftJoin(s.documents, eq(s.documents.id, s.fixedAssets.documentId))
      .where(and(eq(s.fixedAssets.businessId, bid), isNull(s.fixedAssets.deletedAt))).orderBy(s.fixedAssets.inUseFrom, s.fixedAssets.id),
    entriesOf(db as unknown as Tx, bid),
    db.select({ id: s.ledgers.id, name: s.ledgers.name }).from(s.ledgers).where(and(eq(s.ledgers.businessId, bid), isNull(s.ledgers.deletedAt), eq(s.ledgers.groupKey, "fixed_assets"))).orderBy(s.ledgers.name),
  ]);
  const zero = new Decimal(0), sum = { cost: zero, soFar: zero, value: zero }, byLedger = new Map<number, Decimal>(), skipped = new Set<string>();
  let postedUpto: string | null = null;
  const list = rows.map(({ a, type, docNo, at }): AssetRow => {
    const posted = (entries.get(a.id) ?? []).map(({ month, amount }) => ({ month, amount }));
    const soFar = posted.reduce((x, e) => x.plus(e.amount), new Decimal(a.openingDepreciation)), value = new Decimal(a.cost).minus(soFar);
    const opts = { fyStartMonth: books.fy, lockedUntil: books.until };
    for (const m of monthsDue(planOf(a), posted, { ...opts, upTo }).skipped) skipped.add(m);
    const now = posted.find((e) => e.month === month)?.amount ?? monthsDue(planOf(a), posted, { fyStartMonth: books.fy, upTo: month }).due.find((e) => e.month === month)?.amount ?? "0";
    for (const e of posted) if (!postedUpto || e.month > postedUpto) postedUpto = e.month;
    sum.cost = sum.cost.plus(a.cost); sum.soFar = sum.soFar.plus(soFar); sum.value = sum.value.plus(value);
    byLedger.set(a.ledgerId, (byLedger.get(a.ledgerId) ?? zero).plus(value));
    return { id: a.id, documentId: a.documentId, docNo, name: a.name, ledgerId: a.ledgerId, type, inUseFrom: a.inUseFrom, boughtOn: at ? localDay(at, books.tz) : a.inUseFrom, method: a.method as DepreciationMethod | null, lifeYears: a.lifeYears, yearlyRate: a.yearlyRate,
      scrapValue: a.scrapValue, openingDepreciation: a.openingDepreciation, openingUpto: a.openingUpto, cost: new Decimal(a.cost).toFixed(2), soFar: soFar.toFixed(2), value: value.toFixed(2), thisMonth: new Decimal(now).toFixed(2), posted };
  });
  // the books' own figure per type: a difference means an asset missing here, or its cost missing from the books
  const balances = new Map((await ledgerBalances(session, {})).map((b) => [b.key, b.closing]));
  const differs = types.map((t) => ({ name: t.name, books: balances.get(`ledger:${t.id}`) ?? zero, list: byLedger.get(t.id) ?? zero })).filter((t) => t.books.minus(t.list).abs().gte("0.01"))
    .map((t) => ({ name: t.name, books: t.books.toFixed(2), list: t.list.toFixed(2) }));
  return { rows: list, types, total: { cost: sum.cost.toFixed(2), soFar: sum.soFar.toFixed(2), value: sum.value.toFixed(2) }, postedUpto: postedUpto ? monthEnd(postedUpto) : null, skipped: [...skipped].sort().map(monthName), differs, here, fyStartMonth: books.fy, today: localDay(new Date(), books.tz) };
}
