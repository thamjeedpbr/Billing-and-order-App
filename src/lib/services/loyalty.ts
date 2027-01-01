import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import type { LoyaltySnapshot } from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { localDay } from "@/lib/dates";
import { logEvent } from "@/lib/db/log";
import { baseRate, billPoints, loyaltySettings, type LoyaltyChannel, type LoyaltySettings, type RedeemRules, LOYALTY_CHANNELS } from "@/lib/loyalty-config";
import { documentBases } from "./commissions";
import { mayRedeem, pointsOnBill, pointsShareOf } from "./loyalty-pay";
import type { Tx } from "./stock";

/**
 * Customer loyalty points (modules/loyalty.md). Not a "use server" file: the posting services call
 * `syncDocumentLoyalty` inside their own transaction (through commissions.ts syncDocumentCommissions /
 * syncPaidCommissions, which every sale path already calls); `app/(app)/loyalty/actions.ts` wraps the rest.
 *
 * Sync-to-target, as commissions: for one bill, work out the points it should have given now and write one signed
 * `earn` delta where the ledger disagrees. One path handles billing, edits, returns, cancel, un-cancel, merges and
 * "earn when paid". The rates are frozen on the bill's first entry (rate_snapshot), so later rate changes never
 * rewrite old bills.
 */

type Biz = { id: number; enabledModules: Record<string, unknown> | null; settings: Record<string, unknown> | null; timeZone: string | null };

async function loadBiz(tx: Tx, bid: number): Promise<Biz | null> {
  const [b] = await tx.select({ id: s.businesses.id, enabledModules: s.businesses.enabledModules, settings: s.businesses.settings, timeZone: s.businesses.timeZone })
    .from(s.businesses).where(eq(s.businesses.id, bid));
  return b ? { id: b.id, enabledModules: (b.enabledModules ?? null) as Record<string, unknown> | null, settings: (b.settings ?? null) as Record<string, unknown> | null, timeZone: b.timeZone } : null;
}

/** One customer's points change at a time (earn, adjust, and later redeem / to wallet). */
async function lockContact(tx: Tx, contactId: number) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('loyalty'), ${contactId}::int)`);
}

/** A customer's points now: Σ of the ledger. */
export async function loyaltyBalance(db: Tx, bid: number, contactId: number): Promise<Decimal> {
  const [r] = await db.execute<{ p: string }>(sql`select coalesce(sum(points), 0)::text as p from loyalty_entries where business_id = ${bid} and contact_id = ${contactId}`);
  return new Decimal(r?.p ?? 0);
}

/** The channel a bill came through (Settings › Loyalty "Bills that earn"). */
function channelOf(d: { subType: string | null; source: string | null; laneId: number | null; fromWeb: boolean }): LoyaltyChannel {
  if (d.subType === "repair") return "repair";
  if (d.subType === "rental") return "rental";
  if (d.laneId != null) return "lanes";
  if (d.fromWeb || d.source === "web") return "online";
  return d.subType === "pos" ? "pos" : "counter";
}

/** The rates in force for a bill of `channel` made on `day` (its base rate from settings + the category rules active then). */
async function snapshotFor(tx: Tx, bid: number, cfg: LoyaltySettings, channel: LoyaltyChannel, at: Date, day: string): Promise<LoyaltySnapshot> {
  const rules = await tx.select().from(s.loyaltyRules).where(and(eq(s.loyaltyRules.businessId, bid),
    sql`${s.loyaltyRules.createdAt} <= ${at.toISOString()}::timestamptz`,
    sql`(${s.loyaltyRules.deactivatedAt} is null or ${s.loyaltyRules.deactivatedAt} > ${at.toISOString()}::timestamptz)`,
    sql`(${s.loyaltyRules.validFrom} is null or ${s.loyaltyRules.validFrom} <= ${day}::date)`,
    sql`(${s.loyaltyRules.validTo} is null or ${s.loyaltyRules.validTo} >= ${day}::date)`)).orderBy(desc(s.loyaltyRules.id));
  const rate = baseRate(cfg, channel);
  return {
    earnPoints: String(rate.earnPoints), earnPer: String(rate.earnPer), count: cfg.count, rounding: cfg.rounding, minBill: String(cfg.minBill), when: cfg.when,
    rules: rules.map((r) => ({ id: r.id, categoryId: r.categoryId, subCategoryId: r.subCategoryId, earnPoints: r.earnPoints, earnPer: r.earnPer, mode: r.mode })),
  };
}

/**
 * The points one bill gives at `snap`'s rates, on what is left of it after its returns, and the amount they were counted
 * on. `draft` counts the bill as it stands before it is finalised (the repair job's "Points on delivery").
 */
async function documentPoints(tx: Tx, bid: number, docId: number, snap: LoyaltySnapshot, opts: { net: Decimal; pointsPaid: Decimal.Value; draft?: boolean }) {
  const lines = await tx.execute<{ exc: string; inc: string; category_id: number | null; sub_category_id: number | null }>(sql`
    with x as (select id, case when type = 'sale_return' then -1 else 1 end as sign from documents
                where business_id = ${bid} and ((status = 'final' and (id = ${docId} or (parent_id = ${docId} and type = 'sale_return'))) ${opts.draft ? sql`or id = ${docId}` : sql``}))
    select (x.sign * dl.quantity * dl.unit_price_exc)::text as exc, (x.sign * dl.quantity * (dl.unit_price_exc + dl.unit_tax))::text as inc,
           p.category_id::int, p.sub_category_id::int
      from document_lines dl join x on x.id = dl.document_id left join products p on p.id = dl.product_id`);
  const excSum = lines.reduce((a, l) => a.plus(l.exc), new Decimal(0));
  // the header discount (and money-only credit notes) spread over the lines by value: the bill's net before tax ÷ its lines
  const netExc = (await documentBases(tx, bid, docId, { draft: opts.draft })).order_total;
  const discFactor = excSum.gt(0.005) ? Decimal.min(Decimal.max(netExc.div(excSum), 0), 1) : new Decimal(0);
  const counted = snap.count === "inc" ? lines.reduce((a, l) => a.plus(l.inc), new Decimal(0)).mul(discFactor) : netExc;
  // the part of the bill paid with points never earns points
  const pointsShare = opts.net.gt(0.005) ? Decimal.min(new Decimal(opts.pointsPaid).div(opts.net), 1) : new Decimal(0);
  const own = new Decimal(1).minus(pointsShare);
  return {
    base: counted.mul(own).toDecimalPlaces(4),
    points: billPoints(snap, lines.map((l) => ({ amount: snap.count === "inc" ? l.inc : l.exc, categoryId: l.category_id, subCategoryId: l.sub_category_id })), { factor: discFactor.mul(own), counted }),
  };
}

/**
 * Bring the points of one sale bill in line with what it should be. Call inside the posting transaction after the
 * bill, a return on it, an edit, a cancellation, a merge or a payment change. Cheap when the module is off.
 */
export async function syncDocumentLoyalty(tx: Tx, bid: number, docId: number): Promise<{ changed: number }> {
  const existing = await tx.execute<{ contact_id: number; pts: string; snap: LoyaltySnapshot | null }>(sql`
    select contact_id::int, sum(points)::text as pts, (array_agg(rate_snapshot order by id) filter (where rate_snapshot is not null))[1] as snap
      from loyalty_entries where business_id = ${bid} and source_type = 'document' and source_id = ${docId} and kind = 'earn' group by contact_id`);
  const biz = await loadBiz(tx, bid);
  if (!biz) return { changed: 0 };
  const on = Boolean(biz.enabledModules?.loyalty);
  if (!on && !existing.length) return { changed: 0 };

  const [d] = await tx.execute<{ id: number; type: string; status: string; sub_type: string | null; source: string | null; lane_id: number | null; contact_id: number | null;
    is_default: boolean | null; member: boolean | null; at: string; grand: string; paid: string; returned: string; merged: boolean; from_web: boolean; points_paid: string }>(sql`
    select d.id::int, d.type, d.status, d.sub_type, d.source, d.lane_id::int, d.contact_id::int, c.is_default, c.loyalty_member as member,
           coalesce(d.finalised_at, d.doc_date)::text as at, d.grand_total::text as grand, d.paid_total::text as paid,
           coalesce((select sum(r.grand_total) from documents r where r.business_id = ${bid} and r.parent_id = d.id and r.type = 'sale_return' and r.status = 'final'), 0)::text as returned,
           (d.meta ? 'mergedInto') as merged,
           exists (select 1 from documents o where o.id = d.parent_id and o.source = 'web') as from_web,
           (coalesce((select sum(pa.amount) from payment_allocations pa join payments p on p.id = pa.payment_id join payment_methods pm on pm.id = p.payment_method_id
                      where pa.document_id = d.id and p.deleted_at is null and pm.kind = 'loyalty'), 0)
           -- less the points its returns gave back
           - coalesce((select sum(pa.amount) from payment_allocations pa join documents r on r.id = pa.document_id join payments p on p.id = pa.payment_id join payment_methods pm on pm.id = p.payment_method_id
                      where r.parent_id = d.id and r.type = 'sale_return' and r.status = 'final' and p.direction = 'out' and p.deleted_at is null and pm.kind = 'loyalty'), 0))::text as points_paid
      from documents d left join contacts c on c.id = d.contact_id
     where d.id = ${docId} and d.business_id = ${bid}`);
  if (!d || d.type !== "sale") return { changed: 0 };

  const cfg = loyaltySettings(biz.settings);
  const at = new Date(d.at);
  const tz = biz.timeZone;
  const had = new Map(existing.map((e) => [Number(e.contact_id), new Decimal(e.pts)]));
  const frozen = existing.find((e) => e.snap)?.snap ?? null;

  // what the bill should have given, and to whom (a changed customer moves the points)
  let target = new Decimal(0), base = new Decimal(0);
  let snap: LoyaltySnapshot | null = frozen;
  const earner = d.contact_id != null && !d.is_default ? Number(d.contact_id) : null;
  // a bill earns only while it stands on its own: final, not merged into another (the kept invoice earns on its lines)
  const stands = d.status === "final" && !d.merged && earner != null;
  // the first time a bill earns, it must pass today's rules (module on, channel, who); after that it keeps earning
  // points start when the rates were first saved (Settings › Loyalty): older bills never start earning on an edit
  const started = cfg.startedAt != null && at.getTime() >= new Date(cfg.startedAt).getTime();
  const channel = channelOf({ subType: d.sub_type, source: d.source, laneId: d.lane_id, fromWeb: d.from_web });
  const firstOk = on && started && cfg.channels[channel] && (cfg.who === "all" || Boolean(d.member));
  if (stands && (frozen || firstOk)) {
    snap ??= await snapshotFor(tx, bid, cfg, channel, at, localDay(at, tz));
    const net = new Decimal(d.grand).minus(d.returned);
    const fullyPaid = net.lte(0.005) || new Decimal(d.paid).gte(new Decimal(d.grand).minus(0.005));
    if (snap.when === "billed" || fullyPaid) {
      ({ points: target, base } = await documentPoints(tx, bid, docId, snap, { net, pointsPaid: d.points_paid }));
    }
  }

  const people = new Set<number>([...had.keys(), ...(earner != null ? [earner] : [])]);
  let changed = 0;
  for (const cid of people) {
    const want = cid === earner ? target : new Decimal(0);
    const before = had.get(cid) ?? new Decimal(0);
    const delta = want.minus(before);
    if (delta.abs().lt(0.005)) continue;
    await lockContact(tx, cid);
    const first = !had.has(cid);
    const note = d.status === "cancelled" ? "Bill cancelled" : d.merged ? "Merged into another bill" : cid !== earner ? "Bill moved to another customer"
      : first ? null : delta.lt(0) ? (new Decimal(d.returned).gt(0) ? "Items returned" : "Bill changed") : snap?.when === "paid" ? "Bill paid" : "Bill changed";
    await tx.insert(s.loyaltyEntries).values({
      businessId: bid, contactId: cid, kind: "earn", points: delta.toFixed(4), sourceType: "document", sourceId: docId,
      baseAmount: cid === earner ? base.toFixed(4) : null, rateSnapshot: snap,
      entryDate: localDay(first && snap?.when !== "paid" ? at : new Date(), tz), note,
    });
    changed++;
  }
  return { changed };
}

// ───────────────────────────── settings ─────────────────────────────
export const loyaltySettingsSchema = z.object({
  earnPoints: z.coerce.number().min(0, "Can't be negative").max(1_000_000),
  earnPer: z.coerce.number().positive("Enter the amount for these points").max(1_000_000_000),
  repairRate: z.enum(["same", "own"]).default("same"),
  repairEarnPoints: z.coerce.number().min(0, "Can't be negative").max(1_000_000).default(1),
  repairEarnPer: z.coerce.number().positive("Enter the amount for these points").max(1_000_000_000).default(100),
  count: z.enum(["exc", "inc"]), when: z.enum(["billed", "paid"]), rounding: z.enum(["whole", "2dp"]),
  minBill: z.coerce.number().min(0).max(1_000_000_000),
  channels: z.object(Object.fromEntries(LOYALTY_CHANNELS.map((c) => [c, z.boolean()])) as Record<LoyaltyChannel, z.ZodBoolean>),
  who: z.enum(["all", "members"]),
  pointValue: z.coerce.number().min(0).max(1_000_000),
  minRedeem: z.coerce.number().min(0, "Can't be negative").max(1_000_000_000),
  redeemStep: z.coerce.number().min(0.01, "At least 0.01").max(1_000_000),
  maxSharePct: z.coerce.number().min(0).max(100, "At most 100 %"),
  toWallet: z.boolean(), minToWallet: z.coerce.number().min(0).max(1_000_000_000), toWalletSelf: z.boolean(),
  printOnBill: z.boolean(),
});

export async function saveLoyaltySettings(tx: Tx, session: Session, input: z.infer<typeof loyaltySettingsSchema>) {
  const bid = session.business!.id;
  const [cur] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid)).for("update");
  const stored = loyaltySettings((cur?.settings ?? {}) as Record<string, unknown>);
  // the first save starts the programme: bills from now on earn (modules/loyalty.md §5, no backfill)
  const value = loyaltySettings({ loyalty: { ...input, startedAt: stored.startedAt ?? new Date().toISOString() } });
  await tx.update(s.businesses).set({ settings: sql`jsonb_set(coalesce(${s.businesses.settings}, '{}'::jsonb), '{loyalty}', ${JSON.stringify(value)}::jsonb)` }).where(eq(s.businesses.id, bid));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "business", entityId: bid, action: "loyalty_settings", changes: value as unknown as Record<string, unknown> });
  return value;
}

// ───────────────────────────── category rules ─────────────────────────────
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date");
export const loyaltyRuleSchema = z.object({
  /** set = this replaces that rule (it is stopped and a new one added) */
  replaceId: z.coerce.number().int().positive().nullable().default(null),
  categoryId: z.coerce.number().int().positive("Pick a category"),
  subCategoryId: z.coerce.number().int().positive().nullable().default(null),
  earnPoints: z.coerce.number().min(0, "Can't be negative").max(1_000_000),
  earnPer: z.coerce.number().positive("Enter the amount for these points").max(1_000_000_000),
  mode: z.enum(s.LOYALTY_RULE_MODES),
  validFrom: ymd.nullable().default(null),
  validTo: ymd.nullable().default(null),
}).refine((r) => !r.validFrom || !r.validTo || r.validFrom <= r.validTo, { message: "The end date is before the start date", path: ["validTo"] });

/** Do two date ranges (null = open) overlap? */
const overlaps = (a: { validFrom: string | null; validTo: string | null }, b: { validFrom: string | null; validTo: string | null }) =>
  (a.validFrom == null || b.validTo == null || a.validFrom <= b.validTo) && (b.validFrom == null || a.validTo == null || b.validFrom <= a.validTo);

export async function saveLoyaltyRule(tx: Tx, session: Session, input: z.infer<typeof loyaltyRuleSchema>) {
  const bid = session.business!.id;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('loyalty_rules'), ${bid}::int)`);
  const [cat] = await tx.select({ id: s.categories.id, parentId: s.categories.parentId }).from(s.categories)
    .where(and(eq(s.categories.id, input.categoryId), eq(s.categories.businessId, bid), sql`${s.categories.deletedAt} is null`));
  if (!cat) throw new AppError("Pick a category", "categoryId");
  if (input.subCategoryId != null) {
    const [sub] = await tx.select({ id: s.categories.id }).from(s.categories)
      .where(and(eq(s.categories.id, input.subCategoryId), eq(s.categories.businessId, bid), eq(s.categories.parentId, input.categoryId), sql`${s.categories.deletedAt} is null`));
    if (!sub) throw new AppError("Pick a sub-category of that category", "subCategoryId");
  }
  const now = new Date();
  if (input.replaceId) {
    const [old] = await tx.update(s.loyaltyRules).set({ isActive: false, deactivatedAt: now })
      .where(and(eq(s.loyaltyRules.id, input.replaceId), eq(s.loyaltyRules.businessId, bid), eq(s.loyaltyRules.isActive, true))).returning({ id: s.loyaltyRules.id });
    if (!old) throw new AppError("That rule was changed meanwhile — reload and try again", undefined, "CONFLICT");
  }
  // two active rules for the same category and overlapping dates would make the rate ambiguous
  const same = await tx.select({ id: s.loyaltyRules.id, validFrom: s.loyaltyRules.validFrom, validTo: s.loyaltyRules.validTo }).from(s.loyaltyRules)
    .where(and(eq(s.loyaltyRules.businessId, bid), eq(s.loyaltyRules.isActive, true), eq(s.loyaltyRules.categoryId, input.categoryId),
      input.subCategoryId == null ? sql`${s.loyaltyRules.subCategoryId} is null` : eq(s.loyaltyRules.subCategoryId, input.subCategoryId)));
  if (same.some((r) => overlaps(r, input))) throw new AppError("There is already a rule for this category on these dates — edit that one, or pick other dates", "categoryId");
  const [r] = await tx.insert(s.loyaltyRules).values({
    businessId: bid, categoryId: input.categoryId, subCategoryId: input.subCategoryId, earnPoints: new Decimal(input.earnPoints).toFixed(4), earnPer: new Decimal(input.earnPer).toFixed(4),
    mode: input.mode, validFrom: input.validFrom, validTo: input.validTo, createdBy: session.user.id, createdAt: now,
  }).returning({ id: s.loyaltyRules.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "loyalty_rule", entityId: r!.id, action: input.replaceId ? "replaced" : "created", changes: input as unknown as Record<string, unknown> });
  return { id: r!.id };
}

export async function stopLoyaltyRule(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const [r] = await tx.update(s.loyaltyRules).set({ isActive: false, deactivatedAt: new Date() })
    .where(and(eq(s.loyaltyRules.id, id), eq(s.loyaltyRules.businessId, bid), eq(s.loyaltyRules.isActive, true))).returning({ id: s.loyaltyRules.id });
  if (!r) throw new AppError("That rule is not active", undefined, "CONFLICT");
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "loyalty_rule", entityId: id, action: "stopped", changes: {} });
  return { id };
}

export type LoyaltyRuleRow = { id: number; categoryId: number; category: string; subCategoryId: number | null; subCategory: string | null; earnPoints: string; earnPer: string; mode: s.LoyaltyRuleMode; validFrom: string | null; validTo: string | null; isActive: boolean };

/** Active rules first, then the 30 most recently stopped (for "Copy"). */
export async function listLoyaltyRules(db: Tx, bid: number): Promise<LoyaltyRuleRow[]> {
  const rows = await db.execute<{ id: number; category_id: number; category: string; sub_category_id: number | null; sub_category: string | null; earn_points: string; earn_per: string; mode: s.LoyaltyRuleMode; valid_from: string | null; valid_to: string | null; is_active: boolean }>(sql`
    (select r.id::int, r.category_id::int, c.name as category, r.sub_category_id::int, sc.name as sub_category, r.earn_points::text, r.earn_per::text, r.mode, r.valid_from::text, r.valid_to::text, r.is_active
       from loyalty_rules r join categories c on c.id = r.category_id left join categories sc on sc.id = r.sub_category_id
      where r.business_id = ${bid} and r.is_active)
    union all
    (select r.id::int, r.category_id::int, c.name, r.sub_category_id::int, sc.name, r.earn_points::text, r.earn_per::text, r.mode, r.valid_from::text, r.valid_to::text, r.is_active
       from loyalty_rules r join categories c on c.id = r.category_id left join categories sc on sc.id = r.sub_category_id
      where r.business_id = ${bid} and not r.is_active order by r.deactivated_at desc limit 30)`);
  return rows.map((r) => ({ id: Number(r.id), categoryId: Number(r.category_id), category: r.category, subCategoryId: r.sub_category_id == null ? null : Number(r.sub_category_id), subCategory: r.sub_category,
    earnPoints: r.earn_points, earnPer: r.earn_per, mode: r.mode, validFrom: r.valid_from, validTo: r.valid_to, isActive: r.is_active }))
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || (a.isActive ? a.category.localeCompare(b.category) : 0));
}

// ───────────────────────────── a customer's points ─────────────────────────────
export const adjustSchema = z.object({
  contactId: z.coerce.number().int().positive(),
  direction: z.enum(["add", "deduct"]),
  points: z.coerce.number().positive("Enter the points").max(100_000_000),
  note: z.string().trim().min(2, "Say why (it shows in the history)").max(200),
});

/** Add or deduct points by hand (a bonus, a correction). A deduction can't take the balance below 0. */
export async function adjustLoyaltyPoints(tx: Tx, session: Session, input: z.infer<typeof adjustSchema>) {
  const bid = session.business!.id;
  const [c] = await tx.select({ id: s.contacts.id, isDefault: s.contacts.isDefault }).from(s.contacts)
    .where(and(eq(s.contacts.id, input.contactId), eq(s.contacts.businessId, bid), sql`${s.contacts.deletedAt} is null`));
  if (!c || c.isDefault) throw new AppError("Pick a customer", "contactId");
  await lockContact(tx, c.id);
  const pts = new Decimal(input.points).toDecimalPlaces(2);
  const bal = await loyaltyBalance(tx, bid, c.id);
  if (input.direction === "deduct" && pts.gt(Decimal.max(bal, 0).plus(0.005))) throw new AppError(`They have only ${bal.toDecimalPlaces(2).toString()} points`, "points");
  const signed = input.direction === "add" ? pts : pts.neg();
  const [e] = await tx.insert(s.loyaltyEntries).values({
    businessId: bid, contactId: c.id, kind: "adjust", points: signed.toFixed(4), sourceType: "manual",
    entryDate: localDay(new Date(), session.business!.timeZone), note: input.note, createdBy: session.user.id,
  }).returning({ id: s.loyaltyEntries.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "contact", entityId: c.id, action: "loyalty_adjust", changes: { points: signed.toFixed(2), note: input.note } });
  return { id: e!.id, balance: bal.plus(signed).toFixed(2) };
}

export type LoyaltyHistoryRow = { id: number; date: string; kind: s.LoyaltyKind; points: string; balance: string; note: string | null; docId: number | null; docNo: string | null; /** the repair job this bill is for, when there is one */ jobId: number | null; jobNo: string | null; by: string | null };

/** A customer's points: balance, this year's totals and the history newest first with the balance after each line. */
export async function loyaltyOverview(db: Tx, bid: number, contactId: number, opts: { limit?: number; tz?: string | null } = {}) {
  const limit = Math.min(opts.limit ?? 200, 1000);
  const yearStart = `${localDay(new Date(), opts.tz).slice(0, 4)}-01-01`;
  const [tot] = await db.execute<{ bal: string; earned: string; earn_bills: number; spent: string; to_wallet: string }>(sql`
    select coalesce(sum(points), 0)::text as bal,
           coalesce(sum(points) filter (where kind = 'earn' and entry_date >= ${yearStart}::date), 0)::text as earned,
           count(distinct source_id) filter (where kind = 'earn' and entry_date >= ${yearStart}::date and points > 0)::int as earn_bills,
           coalesce(-sum(points) filter (where kind = 'redeem' and entry_date >= ${yearStart}::date), 0)::text as spent,
           coalesce(-sum(points) filter (where kind = 'to_wallet' and entry_date >= ${yearStart}::date), 0)::text as to_wallet
      from loyalty_entries where business_id = ${bid} and contact_id = ${contactId}`);
  const rows = await db.execute<{ id: number; date: string; kind: s.LoyaltyKind; points: string; balance: string; note: string | null; doc_id: number | null; doc_no: string | null; job_id: number | null; job_no: string | null; by: string | null }>(sql`
    select * from (
      select e.id::int, e.entry_date::text as date, e.kind, e.points::text,
             (sum(e.points) over (order by e.entry_date, e.id))::text as balance, e.note,
             d.id::int as doc_id, d.doc_no, j.id::int as job_id, j.job_no,
             nullif(trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), '') as by
        from loyalty_entries e
        -- points spent or given back name their payment: the bill is the document it is set against (a return's or an edit's: its bill)
        left join lateral (select case when dx.type in ('sale_return', 'sale_revision') then dx.parent_id else dx.id end as id from payment_allocations pa join documents dx on dx.id = pa.document_id
                            where e.source_type = 'payment' and pa.payment_id = e.source_id order by pa.document_id limit 1) pd on true
        left join documents d on d.id = case when e.source_type = 'document' then e.source_id else pd.id end and d.business_id = ${bid}
        left join lateral (select id, job_no from repair_jobs where sale_document_id = d.id and business_id = ${bid} and deleted_at is null order by id limit 1) j on true
        left join users u on u.id = e.created_by
       where e.business_id = ${bid} and e.contact_id = ${contactId}) h
     order by date desc, id desc limit ${limit}`);
  return {
    balance: tot?.bal ?? "0", earnedThisYear: tot?.earned ?? "0", earnBills: Number(tot?.earn_bills ?? 0), spentThisYear: tot?.spent ?? "0", toWalletThisYear: tot?.to_wallet ?? "0",
    history: rows.map((r): LoyaltyHistoryRow => ({ id: Number(r.id), date: r.date, kind: r.kind, points: r.points, balance: r.balance, note: r.note, docId: r.doc_id == null ? null : Number(r.doc_id), docNo: r.doc_no, jobId: r.job_id == null ? null : Number(r.job_id), jobNo: r.job_no, by: r.by })),
  };
}

/** Points of several customers at once (the repair customer picker, lists). */
export async function loyaltyBalances(db: Tx, bid: number, contactIds: number[]): Promise<Map<number, string>> {
  if (!contactIds.length) return new Map();
  const rows = await db.execute<{ id: number; p: string }>(sql`select contact_id::int as id, sum(points)::text as p from loyalty_entries
    where business_id = ${bid} and contact_id = any(${`{${contactIds.join(",")}}`}::bigint[]) group by contact_id`);
  return new Map(rows.map((r) => [Number(r.id), r.p]));
}

/** What one bill earned (net of its returns; null = no entry), the points spent on it and not given back, and the customer's balance now — for the printed bill. */
export async function billLoyalty(db: Tx, bid: number, docId: number) {
  const [r] = await db.execute<{ contact_id: number | null; earned: string | null; balance: string | null }>(sql`
    select d.contact_id::int,
           (select sum(points)::text from loyalty_entries where business_id = ${bid} and source_type = 'document' and source_id = d.id and kind = 'earn') as earned,
           (select sum(points)::text from loyalty_entries where business_id = ${bid} and contact_id = d.contact_id) as balance
      from documents d where d.id = ${docId} and d.business_id = ${bid}`);
  if (!r) return null;
  const used = (await pointsOnBill(db, bid, docId)).points;
  if (r.earned == null && used.lte(0)) return null;
  return { earned: r.earned, used: used.toString(), balance: r.balance ?? "0" };
}

export type RepairLoyalty = {
  /** the customer's points now, and the minimum to redeem (PointsTag) */
  balance: string; min: number;
  /** what this job's bill gave, net of returns; null = nothing yet */
  earned: string | null;
  /** what its bill would give as it stands now; null = it gives none (switched off, not a member) or it has been billed and earned */
  expected: string | null;
  /** an expected amount comes at delivery, or once the bill is fully paid */
  when: "billed" | "paid";
  /** paying with points: the rules, when this person may take them here (loyalty-pay.ts); null = not offered */
  redeem: (RedeemRules & { used: string }) | null;
  /** points already spent on the bill and not given back; null = none. A refund gives `held` of `worth` back as points */
  spent: { points: string; held: string; worth: string } | null;
};

/**
 * Loyalty on a repair job's page and receipt: null when the module is off or the viewer may not see points. Only reads:
 * the points themselves are written by syncDocumentLoyalty when the job is delivered and its bill is made.
 */
export async function repairLoyalty(db: Tx, session: Session, job: { contactId: number; saleDocumentId: number | null; isInternal: boolean }): Promise<RepairLoyalty | null> {
  if (job.isInternal || !can(session, "loyalty.view")) return null;
  const bid = session.business!.id;
  const cfg = loyaltySettings(session.business!.settings as Record<string, unknown>);
  const [c] = await db.select({ isDefault: s.contacts.isDefault, member: s.contacts.loyaltyMember }).from(s.contacts).where(and(eq(s.contacts.id, job.contactId), eq(s.contacts.businessId, bid)));
  if (!c || c.isDefault) return null;
  const out: RepairLoyalty = { balance: (await loyaltyBalance(db, bid, job.contactId)).toString(), min: cfg.minRedeem, earned: null, expected: null, when: cfg.when,
    redeem: mayRedeem(session) && cfg.pointValue > 0 ? { pointValue: cfg.pointValue, minRedeem: cfg.minRedeem, redeemStep: cfg.redeemStep, maxSharePct: cfg.maxSharePct, used: "0" } : null, spent: null };
  if (!job.saleDocumentId) return out;
  const share = await pointsShareOf(db, bid, job.saleDocumentId);
  if (share.held.gt(0)) {
    out.spent = { points: share.points.toString(), held: share.held.toFixed(2), worth: share.worth.toFixed(2) };
    if (out.redeem) out.redeem.used = share.held.toFixed(2);
  }
  out.earned = (await billLoyalty(db, bid, job.saleDocumentId))?.earned ?? null;
  const [d] = await db.select({ status: s.documents.status, grand: s.documents.grandTotal, at: s.documents.finalisedAt }).from(s.documents).where(and(eq(s.documents.id, job.saleDocumentId), eq(s.documents.businessId, bid)));
  const waiting = d?.status === "final" && cfg.when === "paid" && out.earned == null; // billed on credit: earns when paid
  if (!d || (d.status !== "draft" && !waiting)) return out;
  const at = d.status === "final" && d.at ? d.at : new Date();
  if (!cfg.startedAt || at < new Date(cfg.startedAt) || !cfg.channels.repair || (cfg.who === "members" && !c.member)) return out;
  const snap = await snapshotFor(db, bid, cfg, "repair", at, localDay(at, session.business!.timeZone));
  out.expected = (await documentPoints(db, bid, job.saleDocumentId, snap, { net: new Decimal(d.grand), pointsPaid: share.held, draft: d.status === "draft" })).points.toString();
  return out;
}
