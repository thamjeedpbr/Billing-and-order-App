/**
 * Settings › Loyalty (modules/loyalty.md §2), kept in `businesses.settings.loyalty` (jsonb), and the points sum.
 * Pure: no I/O — the settings screen, the POS and the service share it. Anything missing falls back to the defaults.
 */
import Decimal from "decimal.js";
import type { LoyaltySnapshot } from "@/lib/db/schema/loyalty";

export const LOYALTY_CHANNELS = ["counter", "pos", "online", "repair", "rental", "lanes"] as const;
export type LoyaltyChannel = (typeof LOYALTY_CHANNELS)[number];
export const CHANNEL_LABEL: Record<LoyaltyChannel, string> = { counter: "Counter", pos: "POS", online: "Online", repair: "Repair", rental: "Rental", lanes: "Lanes" };

export type LoyaltySettings = {
  /** `earnPoints` points for every `earnPer` spent */
  earnPoints: number;
  earnPer: number;
  /** repair bills earn at the rate above, or at their own (`repairEarnPoints` for every `repairEarnPer`) */
  repairRate: "same" | "own";
  repairEarnPoints: number;
  repairEarnPer: number;
  /** the bill amount counted: before tax after discounts, or with tax */
  count: "exc" | "inc";
  /** earn when the bill is made, or only once it is fully paid */
  when: "billed" | "paid";
  rounding: "whole" | "2dp";
  /** bills below this earn nothing (0 = any) */
  minBill: number;
  channels: Record<LoyaltyChannel, boolean>;
  /** every named customer, or only customers marked as loyalty members */
  who: "all" | "members";
  /** what 1 point is worth when spent */
  pointValue: number;
  /** points a customer must have before they can redeem (below it they only see them) */
  minRedeem: number;
  /** redeem in steps of (1 = any amount) */
  redeemStep: number;
  /** most of a bill that can be paid with points, % */
  maxSharePct: number;
  /** points → wallet (spend-only wallet money) */
  toWallet: boolean;
  minToWallet: number;
  toWalletSelf: boolean;
  /** "You earned … points" on the printed bill */
  printOnBill: boolean;
  /** when the rates were first saved: bills from then on earn (null = not started yet, nothing earns) */
  startedAt: string | null;
};

export const DEFAULT_LOYALTY: LoyaltySettings = {
  earnPoints: 1, earnPer: 100, repairRate: "same", repairEarnPoints: 1, repairEarnPer: 100, count: "exc", when: "billed", rounding: "whole", minBill: 0,
  channels: { counter: true, pos: true, online: true, repair: true, rental: true, lanes: true },
  who: "all",
  pointValue: 1, minRedeem: 100, redeemStep: 10, maxSharePct: 50,
  toWallet: false, minToWallet: 500, toWalletSelf: false,
  printOnBill: true,
  startedAt: null,
};

const num = (v: unknown, d: number, lo: number, hi: number) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
const pick = <T extends string>(v: unknown, opts: readonly T[], d: T): T => ((opts as readonly unknown[]).includes(v) ? (v as T) : d);

/** The business's loyalty settings, filled in with the defaults (never trusts the stored jsonb). */
export function loyaltySettings(settings: Record<string, unknown> | null | undefined): LoyaltySettings {
  const r = (((settings ?? {}) as { loyalty?: Partial<LoyaltySettings> }).loyalty ?? {}) as Partial<LoyaltySettings>;
  const d = DEFAULT_LOYALTY;
  const ch = (r.channels ?? {}) as Partial<Record<LoyaltyChannel, boolean>>;
  return {
    earnPoints: num(r.earnPoints, d.earnPoints, 0, 1_000_000),
    earnPer: num(r.earnPer, d.earnPer, 0.0001, 1_000_000_000) || d.earnPer,
    repairRate: pick(r.repairRate, ["same", "own"] as const, d.repairRate),
    repairEarnPoints: num(r.repairEarnPoints, d.repairEarnPoints, 0, 1_000_000),
    repairEarnPer: num(r.repairEarnPer, d.repairEarnPer, 0.0001, 1_000_000_000) || d.repairEarnPer,
    count: pick(r.count, ["exc", "inc"] as const, d.count),
    when: pick(r.when, ["billed", "paid"] as const, d.when),
    rounding: pick(r.rounding, ["whole", "2dp"] as const, d.rounding),
    minBill: num(r.minBill, d.minBill, 0, 1_000_000_000),
    channels: Object.fromEntries(LOYALTY_CHANNELS.map((c) => [c, bool(ch[c], d.channels[c])])) as Record<LoyaltyChannel, boolean>,
    who: pick(r.who, ["all", "members"] as const, d.who),
    pointValue: num(r.pointValue, d.pointValue, 0, 1_000_000),
    minRedeem: num(r.minRedeem, d.minRedeem, 0, 1_000_000_000),
    redeemStep: num(r.redeemStep, d.redeemStep, 0.01, 1_000_000) || 1,
    maxSharePct: num(r.maxSharePct, d.maxSharePct, 0, 100),
    toWallet: bool(r.toWallet, d.toWallet),
    minToWallet: num(r.minToWallet, d.minToWallet, 0, 1_000_000_000),
    toWalletSelf: bool(r.toWalletSelf, d.toWalletSelf),
    printOnBill: bool(r.printOnBill, d.printOnBill),
    startedAt: typeof r.startedAt === "string" && !Number.isNaN(Date.parse(r.startedAt)) ? r.startedAt : null,
  };
}

/** The base rate a bill of this channel earns at: repairs may have their own (Settings › Loyalty "Points on repairs"). */
export function baseRate(s: Pick<LoyaltySettings, "earnPoints" | "earnPer" | "repairRate" | "repairEarnPoints" | "repairEarnPer">, channel: LoyaltyChannel) {
  return channel === "repair" && s.repairRate === "own" ? { earnPoints: s.repairEarnPoints, earnPer: s.repairEarnPer } : { earnPoints: s.earnPoints, earnPer: s.earnPer };
}

/** "1 point for every ₹100" */
export function earnText(s: Pick<LoyaltySettings, "earnPoints" | "earnPer">, sym: string) {
  const p = s.earnPoints;
  return `${fmtPts(p)} point${p === 1 ? "" : "s"} for every ${sym}${fmtPts(s.earnPer)}`;
}

/** Points shown to people: whole numbers without decimals, else up to 2. */
export function fmtPts(v: number | string | Decimal) {
  const n = new Decimal(v).toDecimalPlaces(2, Decimal.ROUND_DOWN).toNumber();
  return n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

/** A line of a bill as the points sum sees it: its counted amount (signed: a returned line is negative) and its category. */
export type PointsLine = { amount: Decimal.Value; categoryId: number | null; subCategoryId: number | null };

/**
 * The rate a line earns at: a sub-category rule beats a category rule, which beats the base rate.
 * Replace = the rule's rate instead of the base; extra = the base plus the rule's.
 */
export function lineRate(snap: Pick<LoyaltySnapshot, "earnPoints" | "earnPer" | "rules">, line: Pick<PointsLine, "categoryId" | "subCategoryId">): Decimal {
  const base = new Decimal(snap.earnPoints).div(snap.earnPer);
  const rule = (line.subCategoryId != null ? snap.rules.find((r) => r.subCategoryId === line.subCategoryId) : undefined)
    ?? (line.categoryId != null ? snap.rules.find((r) => r.subCategoryId == null && r.categoryId === line.categoryId) : undefined);
  if (!rule) return base;
  const own = new Decimal(rule.earnPoints).div(rule.earnPer);
  return rule.mode === "extra" ? base.plus(own) : own;
}

/**
 * The points a bill earns (modules/loyalty.md §3, §5): each line × its rate, summed, then scaled by `factor` (the
 * header discount spread by value, less the part paid with points), and rounded down once for the whole bill.
 * Never below 0. `counted` is the bill's counted amount, for the minimum-bill check.
 */
export function billPoints(snap: LoyaltySnapshot, lines: PointsLine[], opts: { factor?: Decimal.Value; counted: Decimal.Value }): Decimal {
  if (new Decimal(opts.counted).lt(new Decimal(snap.minBill).minus(0.005)) || new Decimal(opts.counted).lte(0)) return new Decimal(0);
  const raw = lines.reduce((a, l) => a.plus(new Decimal(l.amount).mul(lineRate(snap, l))), new Decimal(0)).mul(opts.factor ?? 1);
  const pts = raw.toDecimalPlaces(snap.rounding === "whole" ? 0 : 2, Decimal.ROUND_DOWN);
  return Decimal.max(pts, 0);
}

/**
 * The most points that can pay a bill (modules/loyalty.md §6): nothing below the minimum; else the balance, capped at
 * the max share of what is due, in steps. Returns points (0 = Points is not offered).
 */
export function maxRedeemPoints(s: Pick<LoyaltySettings, "pointValue" | "minRedeem" | "redeemStep" | "maxSharePct">, balance: Decimal.Value, due: Decimal.Value): Decimal {
  const bal = new Decimal(balance);
  if (s.pointValue <= 0 || bal.lt(s.minRedeem) || bal.lte(0)) return new Decimal(0);
  const capMoney = new Decimal(due).mul(s.maxSharePct).div(100);
  const capPts = capMoney.div(s.pointValue);
  const most = Decimal.min(bal, capPts);
  const step = new Decimal(s.redeemStep);
  return Decimal.max(most.div(step).floor().mul(step), 0);
}

export type RedeemRules = Pick<LoyaltySettings, "pointValue" | "minRedeem" | "redeemStep" | "maxSharePct">;

/**
 * The most points that may go on a bill now. `due` = left to pay, `total` = the whole bill, `used` = points money already
 * on it: the max share holds for the bill as a whole, however many times points are used on it.
 */
export function redeemLimit(s: RedeemRules, o: { balance: Decimal.Value; due: Decimal.Value; total: Decimal.Value; used?: Decimal.Value }): Decimal {
  if (s.maxSharePct <= 0) return new Decimal(0);
  const room = new Decimal(o.total).minus(new Decimal(o.used ?? 0).mul(100).div(s.maxSharePct));
  return maxRedeemPoints(s, o.balance, Decimal.max(Decimal.min(o.due, room), 0));
}

/** What is left to pay on each of several bills once an advance has gone on them, first bill first. */
export function duesAfterAdvance(dues: Decimal.Value[], advance: Decimal.Value): Decimal[] {
  let left = Decimal.max(new Decimal(advance), 0);
  return dues.map((d) => { const due = Decimal.max(new Decimal(d), 0), a = Decimal.min(due, left); left = left.minus(a); return due.minus(a); });
}

/**
 * Points used on several bills paid together (a repair batch): the first bill first, each up to its own max share and in
 * steps. `value` is rounded on the running total, so the parts add up to exactly what all the points are worth.
 */
export function splitPoints(s: RedeemRules, dues: Decimal.Value[], points: Decimal.Value): Array<{ points: Decimal; value: Decimal }> {
  let left = new Decimal(points), used = new Decimal(0);
  const worth = (p: Decimal) => p.mul(s.pointValue).toDecimalPlaces(2);
  return dues.map((due) => {
    const p = Decimal.min(left, maxRedeemPoints(s, Infinity, due)), before = worth(used);
    left = left.minus(p); used = used.plus(p);
    return { points: p, value: worth(used).minus(before) };
  });
}

/** The most points that can go on several bills paid together. */
export function redeemLimitOver(s: RedeemRules, balance: Decimal.Value, dues: Decimal.Value[]): Decimal {
  const all = dues.reduce<Decimal>((a, d) => a.plus(maxRedeemPoints(s, Infinity, d)), new Decimal(0));
  const bal = new Decimal(balance);
  return bal.lt(s.minRedeem) || bal.lte(0) ? new Decimal(0) : Decimal.min(bal.div(s.redeemStep).floor().mul(s.redeemStep), all);
}

/**
 * The part of an amount given back that goes back as points: the share of the bill's payments that were points
 * (`held` of `refundable`), and all of them when everything goes back.
 */
export function pointsPart(amount: Decimal.Value, held: Decimal.Value, refundable: Decimal.Value): Decimal {
  const a = new Decimal(amount), h = new Decimal(held), r = new Decimal(refundable);
  if (h.lte(0) || r.lte(0) || a.lte(0)) return new Decimal(0);
  if (a.gte(r.minus(0.005))) return Decimal.min(h, a);
  return Decimal.min(a.mul(h).div(r).toDecimalPlaces(2), h, a);
}

/** What a printed bill says about points: spent on it (less what was given back), earned by it (net of returns), and the customer's balance now. */
export type PrintLoyalty = { used: string; earned: string; balance: string };

/** The points to print, null where there are none; null = nothing to say. */
export function loyaltyWords(l: PrintLoyalty): { used: string | null; earned: string | null } | null {
  const show = (v: string) => (new Decimal(v).gt(0.004) ? fmtPts(v) : null);
  const used = show(l.used), earned = show(l.earned);
  return used || earned ? { used, earned } : null;
}

/** The same line for the plain-text receipt. */
export function loyaltyText(l: PrintLoyalty): string | null {
  const w = loyaltyWords(l);
  if (!w) return null;
  const said = w.used && w.earned ? `used ${w.used} points, earned ${w.earned}` : w.used ? `used ${w.used} points` : `earned ${w.earned} points`;
  return `You ${said} - balance ${fmtPts(l.balance)}`;
}
