import Decimal from "decimal.js";
import { AppError } from "@/lib/errors";

/**
 * Rental pricing (modules/rental.md §Pricing) — pure functions, no I/O, server side. The screen only shows what
 * `quoteRental` returns; saving a rental runs these again from the products' rates, so the browser never sets a price.
 */
export type Rate = { tier: string; hours: number; price: Decimal.Value; insurancePrice?: Decimal.Value | null };
export type CoverPart = { tier: string; hours: number; units: number; unitPrice: string; amount: string; insuranceUnit: string | null };
export type Cover = { hours: number; parts: CoverPart[]; total: string; insurance: string; label: string };

const TIER_WORD: Record<string, [string, string]> = {
  hour: ["hour", "hours"], half_day: ["half day", "half days"], day: ["day", "days"], week: ["week", "weeks"], fortnight: ["fortnight", "fortnights"], month: ["month", "months"],
};
/** A tier's name: "Day", "Week" … or a custom tier's own length ("6 h block", "3 day block"). */
export function tierName(tier: string, hours: number): string {
  if (TIER_WORD[tier]) return TIER_WORD[tier]![0];
  return hours % 24 === 0 ? `${hours / 24} day block` : `${hours} h block`;
}
/** "1 week + 2 days" */
export function coverLabel(parts: Array<{ tier: string; hours: number; units: number }>): string {
  if (!parts.length) return "—";
  return parts.map((p) => {
    const w = TIER_WORD[p.tier];
    return w ? `${p.units} ${p.units === 1 ? w[0] : w[1]}` : `${p.units} × ${tierName(p.tier, p.hours)}`;
  }).join(" + ");
}

/**
 * Billable hours for [start, end): whole hours, rounded up, after taking off the grace minutes — a return within the
 * grace window does not add a tier. At least 1 hour.
 */
export function rentalHours(start: Date, end: Date, graceMinutes = 0): number {
  const mins = (end.getTime() - start.getTime()) / 60000;
  if (!(mins > 0)) return 1;
  return Math.max(1, Math.ceil(Math.max(mins - Math.max(graceMinutes, 0), 0) / 60 - 1e-9));
}

/** Hours late beyond `end` + grace; 0 when back within the grace window. */
export function lateHours(end: Date, returnedAt: Date, graceMinutes = 0): number {
  const mins = (returnedAt.getTime() - end.getTime()) / 60000;
  if (mins <= Math.max(graceMinutes, 0)) return 0;
  return Math.max(1, Math.ceil((mins - Math.max(graceMinutes, 0)) / 60 - 1e-9));
}

const MAX_HOURS = 24 * 366 * 3;

/**
 * The cheapest mix of the product's active tiers that covers at least `hours` (unbounded knapsack over hours, money in
 * decimal.js). Ties: fewer units, then larger tiers. Example: day 500, week 2,500 → 9 days = 1 week + 2 days = 3,500.
 */
export function cheapestCover(rates: Rate[], hours: number): Cover {
  const rs = rates.filter((r) => r.hours > 0 && new Decimal(r.price).gte(0)).map((r) => ({ ...r, p: new Decimal(r.price) }))
    .sort((a, b) => b.hours - a.hours);
  if (!rs.length) throw new Error("No rental rates");
  const H = Math.min(Math.max(1, Math.ceil(hours)), MAX_HOURS);
  type Best = { cost: Decimal; units: number; counts: number[] };
  const better = (a: Best, b: Best) => {
    const c = a.cost.cmp(b.cost); if (c !== 0) return c < 0;
    if (a.units !== b.units) return a.units < b.units;
    // larger tiers first: more units of the biggest tier wins (rs is sorted biggest first)
    for (let i = 0; i < rs.length; i++) if (a.counts[i] !== b.counts[i]) return a.counts[i]! > b.counts[i]!;
    return false;
  };
  const dp: Best[] = new Array(H + 1);
  dp[0] = { cost: new Decimal(0), units: 0, counts: rs.map(() => 0) };
  for (let h = 1; h <= H; h++) {
    let best: Best | null = null;
    for (let i = 0; i < rs.length; i++) {
      const prev = dp[Math.max(0, h - rs[i]!.hours)]!;
      const cand: Best = { cost: prev.cost.plus(rs[i]!.p), units: prev.units + 1, counts: prev.counts.map((c, j) => (j === i ? c + 1 : c)) };
      if (!best || better(cand, best)) best = cand;
    }
    dp[h] = best!;
  }
  const b = dp[H]!;
  const parts: CoverPart[] = [];
  let insurance = new Decimal(0);
  rs.forEach((r, i) => {
    const units = b.counts[i]!; if (!units) return;
    const ins = r.insurancePrice != null && r.insurancePrice !== "" ? new Decimal(r.insurancePrice) : null;
    if (ins) insurance = insurance.plus(ins.mul(units));
    parts.push({ tier: r.tier, hours: r.hours, units, unitPrice: r.p.toFixed(2), amount: r.p.mul(units).toFixed(2), insuranceUnit: ins ? ins.toFixed(2) : null });
  });
  return { hours: H, parts, total: b.cost.toFixed(2), insurance: insurance.toFixed(2), label: coverLabel(parts) };
}

/** A line's tier forced by staff: just that tier, as many as cover the hours (e.g. 5 days charged as 1 week). */
export function forcedCover(rates: Rate[], hours: number, force: { tier: string; hours?: number | null }): Cover {
  const r = rates.find((x) => x.tier === force.tier && (force.hours == null || x.hours === force.hours) && x.hours > 0);
  if (!r) throw new AppError(`No ${force.tier.replace(/_/g, " ")} rate for this item`);
  const H = Math.max(1, Math.ceil(hours));
  return coverOf(rates, [{ tier: r.tier, hours: r.hours, units: Math.max(1, Math.ceil(H / r.hours)), unitPrice: r.price }], H);
}

export type ManualPart = { tier: string; hours: number; units: number; unitPrice: Decimal.Value };
/** A breakdown typed by staff (tier, units, unit price per tier); amounts worked out here. Insurance from the item's own tiers. */
export function manualCover(rates: Rate[], parts: ManualPart[], hours: number): Cover {
  const ps = parts.filter((p) => p.units > 0);
  if (!ps.length) throw new AppError("Give at least one tier in the breakdown");
  for (const p of ps) {
    if (!(p.hours > 0) || !Number.isInteger(p.units)) throw new AppError("Each tier needs whole units and its hours");
    if (new Decimal(p.unitPrice).lt(0)) throw new AppError("A price can't be negative");
  }
  return coverOf(rates, ps, Math.max(1, Math.ceil(hours)));
}

/** Build a Cover from parts (merging the same tier + length + price), insurance from the matching rates. */
function coverOf(rates: Rate[], parts: ManualPart[], hours: number): Cover {
  const merged: ManualPart[] = [];
  for (const p of parts) {
    const hit = merged.find((m) => m.tier === p.tier && m.hours === p.hours && new Decimal(m.unitPrice).eq(p.unitPrice));
    if (hit) hit.units += p.units; else merged.push({ ...p });
  }
  merged.sort((a, b) => b.hours - a.hours);
  let total = new Decimal(0), insurance = new Decimal(0);
  const out: CoverPart[] = merged.map((p) => {
    const price = new Decimal(p.unitPrice);
    const r = rates.find((x) => x.tier === p.tier && x.hours === p.hours);
    const ins = r?.insurancePrice != null && r.insurancePrice !== "" ? new Decimal(r.insurancePrice) : null;
    if (ins) insurance = insurance.plus(ins.mul(p.units));
    total = total.plus(price.mul(p.units));
    return { tier: p.tier, hours: p.hours, units: p.units, unitPrice: price.toFixed(2), amount: price.mul(p.units).toFixed(2), insuranceUnit: ins ? ins.toFixed(2) : null };
  });
  return { hours, parts: out, total: total.toFixed(2), insurance: insurance.toFixed(2), label: coverLabel(out) };
}

/** Insurance for a stored breakdown: each tier's insurance price (from today's rates) × units × qty. */
export function insuranceFor(rates: Rate[], parts: Array<{ tier: string; hours: number; units: number }>, qty: Decimal.Value): string {
  const per = parts.reduce((a, p) => {
    const r = rates.find((x) => x.tier === p.tier && x.hours === p.hours);
    return r?.insurancePrice != null && r.insurancePrice !== "" ? a.plus(new Decimal(r.insurancePrice).mul(p.units)) : a;
  }, new Decimal(0));
  return per.mul(qty).toFixed(2);
}

/**
 * Quikpair's "same tier" extension: whole units of the breakdown's main (longest) tier for the extra hours, the leftover
 * covered by the cheapest mix of smaller tiers when that costs less than one more main unit. The tier keeps its price
 * from the breakdown (what the customer was quoted). No breakdown → the cheapest cover of the extra hours.
 */
export function sameTierExtension(rates: Rate[], parts: Array<{ tier: string; hours: number; units: number; unitPrice: Decimal.Value }>, extraHours: number): Cover {
  const H = Math.max(0, Math.ceil(extraHours));
  if (!H) return { hours: 0, parts: [], total: "0.00", insurance: "0.00", label: "—" };
  const main = [...parts].filter((p) => p.hours > 0 && p.units > 0).sort((a, b) => b.hours - a.hours)[0];
  if (!main) return cheapestCover(rates, H);
  const unitPrice = new Decimal(main.unitPrice);
  let units = Math.floor(H / main.hours);
  const remainder = H % main.hours;
  let rest: Cover | null = null;
  if (remainder > 0) {
    const smaller = rates.filter((r) => r.hours > 0 && r.hours < main.hours);
    if (smaller.length) {
      const c = cheapestCover(smaller, remainder);
      if (new Decimal(c.total).gt(0) && new Decimal(c.total).lt(unitPrice)) rest = c;
    }
    if (!rest) units++;
  }
  const out: ManualPart[] = [];
  if (units > 0) out.push({ tier: main.tier, hours: main.hours, units, unitPrice });
  if (rest) out.push(...rest.parts.map((p) => ({ tier: p.tier, hours: p.hours, units: p.units, unitPrice: p.unitPrice })));
  return coverOf(rates, out, H);
}

/** Append an extension's parts to a breakdown (same tier + length + price merge). */
export function mergeBreakdown<T extends { tier: string; hours: number; units: number; unitPrice: string; amount: string }>(base: T[], add: Array<{ tier: string; hours: number; units: number; unitPrice: string }>) {
  const out = base.map((p) => ({ tier: p.tier, hours: p.hours, units: p.units, unitPrice: p.unitPrice, amount: p.amount }));
  for (const a of add) {
    const hit = out.find((p) => p.tier === a.tier && p.hours === a.hours && new Decimal(p.unitPrice).eq(a.unitPrice));
    if (hit) { hit.units += a.units; hit.amount = new Decimal(hit.unitPrice).mul(hit.units).toFixed(2); }
    else out.push({ tier: a.tier, hours: a.hours, units: a.units, unitPrice: new Decimal(a.unitPrice).toFixed(2), amount: new Decimal(a.unitPrice).mul(a.units).toFixed(2) });
  }
  return out.sort((x, y) => y.hours - x.hours);
}

export type ExtraOption = { label: string; perUnit: string; amount: string; parts: CoverPart[] };
/**
 * The two ways to charge extra time (an extension or a late return), for staff to pick (Quikpair RentExtensionService):
 * - sameTier: the line's main tier repeated for the extra hours;
 * - requote: the whole period [start, newEnd) priced again by the cheapest cover, less what the line already charges.
 * Amounts are for `qty` units; never below 0.
 */
export function extraTimeOptions(rates: Rate[], line: { start: Date; parts: Array<{ tier: string; hours: number; units: number; unitPrice: string; amount: string }> }, extraHours: number, newEnd: Date, qty: Decimal.Value, graceMinutes = 0): { sameTier: ExtraOption; requote: ExtraOption } {
  const q = new Decimal(qty);
  const same = sameTierExtension(rates, line.parts, extraHours);
  const whole = cheapestCover(rates, rentalHours(line.start, newEnd, graceMinutes));
  const current = line.parts.reduce((a, p) => a.plus(p.amount), new Decimal(0));
  const reqPer = Decimal.max(new Decimal(whole.total).minus(current), 0);
  return {
    sameTier: { label: same.label, perUnit: same.total, amount: new Decimal(same.total).mul(q).toFixed(2), parts: same.parts },
    requote: { label: whole.label, perUnit: reqPer.toFixed(2), amount: reqPer.mul(q).toFixed(2), parts: whole.parts },
  };
}

export type LineQuoteInput = {
  rates: Rate[]; start: Date; end: Date; qty: Decimal.Value; insurance: boolean; graceMinutes?: number; priceOverride?: Decimal.Value | null;
  /** price on this one tier only (rental.edit_price) */
  forceTier?: { tier: string; hours?: number | null } | null;
  /** a typed breakdown (rental.edit_price) */
  manual?: ManualPart[] | null;
};
export type LineQuote = { hours: number; parts: CoverPart[]; label: string; rent: string; computedRent: string; insurance: string };

/** One rental line: rent = cover × qty (or the override), insurance = Σ the same tiers' insurance × qty when ticked. */
export function quoteLine(i: LineQuoteInput): LineQuote {
  const hours = rentalHours(i.start, i.end, i.graceMinutes ?? 0);
  const c = i.manual?.length ? manualCover(i.rates, i.manual, hours) : i.forceTier ? forcedCover(i.rates, hours, i.forceTier) : cheapestCover(i.rates, hours);
  const qty = new Decimal(i.qty);
  const computed = new Decimal(c.total).mul(qty);
  const rent = i.priceOverride != null && i.priceOverride !== "" ? new Decimal(i.priceOverride) : computed;
  return { hours, parts: c.parts, label: c.label, rent: rent.toFixed(2), computedRent: computed.toFixed(2), insurance: i.insurance ? new Decimal(c.insurance).mul(qty).toFixed(2) : "0.00" };
}

/** Late fee for one booking: the cheapest cover of the hours beyond end + grace, × qty. */
export function lateFee(rates: Rate[], end: Date, returnedAt: Date, qty: Decimal.Value, graceMinutes = 0): { hours: number; label: string; amount: string } {
  const h = lateHours(end, returnedAt, graceMinutes);
  if (!h) return { hours: 0, label: "", amount: "0.00" };
  const c = cheapestCover(rates, h);
  return { hours: h, label: c.label, amount: new Decimal(c.total).mul(qty).toFixed(2) };
}

export type RentalQuoteInput = {
  lines: Array<{ rent: Decimal.Value; insurance: Decimal.Value; lateFee?: Decimal.Value; damage?: Decimal.Value; deposit?: Decimal.Value }>;
  discountType?: "fixed" | "percentage" | null; discountValue?: Decimal.Value;
  deliveryCharge?: Decimal.Value; pickupCharge?: Decimal.Value;
  /** add-ons and their missing / damaged charges (order level, not discounted) */
  addons?: Decimal.Value;
};
export type RentalQuote = { rent: string; insurance: string; extras: string; addons: string; subtotal: string; discount: string; delivery: string; pickup: string; total: string; deposit: string };

/** The order: discount on the pre-tax subtotal (rent + insurance), then delivery and pickup charges; late / damage added. */
export function quoteRental(q: RentalQuoteInput): RentalQuote {
  const sum = (f: (l: RentalQuoteInput["lines"][number]) => Decimal.Value | undefined) => q.lines.reduce((a, l) => a.plus(new Decimal(f(l) ?? 0)), new Decimal(0));
  const rent = sum((l) => l.rent), insurance = sum((l) => l.insurance), extras = sum((l) => new Decimal(l.lateFee ?? 0).plus(l.damage ?? 0));
  const subtotal = rent.plus(insurance);
  const dv = new Decimal(q.discountValue ?? 0);
  let discount = q.discountType === "percentage" ? subtotal.mul(dv).div(100) : q.discountType === "fixed" ? dv : new Decimal(0);
  discount = Decimal.min(Decimal.max(discount, 0), subtotal).toDecimalPlaces(2);
  const delivery = new Decimal(q.deliveryCharge ?? 0), pickup = new Decimal(q.pickupCharge ?? 0), addons = new Decimal(q.addons ?? 0);
  const total = subtotal.minus(discount).plus(delivery).plus(pickup).plus(extras).plus(addons);
  return {
    rent: rent.toFixed(2), insurance: insurance.toFixed(2), extras: extras.toFixed(2), addons: addons.toFixed(2), subtotal: subtotal.toFixed(2), discount: discount.toFixed(2),
    delivery: delivery.toFixed(2), pickup: pickup.toFixed(2), total: total.toFixed(2), deposit: sum((l) => l.deposit).toFixed(2),
  };
}

/** Share `amount` over `weights` in proportion, to the paisa, the last one taking the rounding. */
export function spread(amount: Decimal.Value, weights: Decimal.Value[]): Decimal[] {
  const total = weights.reduce<Decimal>((a, w) => a.plus(w), new Decimal(0));
  const amt = new Decimal(amount);
  if (total.lte(0) || amt.lte(0)) return weights.map(() => new Decimal(0));
  let left = amt;
  return weights.map((w, i) => {
    if (i === weights.length - 1) return left;
    const part = amt.mul(w).div(total).toDecimalPlaces(2);
    left = left.minus(part);
    return part;
  });
}

/** The longest tier in a breakdown (add-ons priced per tier use it). */
export function longestTier(parts: Array<{ tier: string; hours: number }>): string | null {
  return parts.reduce<{ tier: string; hours: number } | null>((a, p) => (!a || p.hours > a.hours ? p : a), null)?.tier ?? null;
}

/**
 * An add-on's unit price: free → 0; flat → the flat price; tier → its price for the longest tier in the rental's
 * breakdown, else its price for the smallest tier it has (Quikpair's rule), else 0.
 */
export function addonUnitPrice(a: { pricing: string; flatPrice?: Decimal.Value | null; tierPrices?: Record<string, number> | null }, parts: Array<{ tier: string; hours: number }>, tierHours: Record<string, number>): string {
  if (a.pricing === "free") return "0.00";
  if (a.pricing === "flat") return new Decimal(a.flatPrice ?? 0).toFixed(2);
  const tp = a.tierPrices ?? {};
  const byLength = [...parts].sort((x, y) => y.hours - x.hours);
  for (const p of byLength) if (tp[p.tier] != null) return new Decimal(tp[p.tier]!).toFixed(2);
  const smallest = Object.keys(tp).filter((k) => tierHours[k] != null).sort((x, y) => tierHours[x]! - tierHours[y]!)[0];
  return smallest ? new Decimal(tp[smallest]!).toFixed(2) : "0.00";
}

/** "2 × day @ ₹500 + 1 × 6 h block @ ₹150" — a line's priced breakdown, spelled out (rental page, agreement). */
export function breakdownText(parts: Array<{ tier: string; hours: number; units: number; unitPrice: Decimal.Value }>, money: (v: string) => string): string {
  if (!parts.length) return "—";
  return parts.map((p) => `${p.units} × ${tierName(p.tier, p.hours)} @ ${money(new Decimal(p.unitPrice).toFixed(2))}`).join(" + ");
}

/** "3d 4h" — how long [start, end) is, in whole hours rounded up (at least 1h). */
export function durationText(start: Date | string, end: Date | string): string {
  const mins = (new Date(end).getTime() - new Date(start).getTime()) / 60000;
  const hours = Math.max(1, Math.ceil(mins / 60 - 1e-9));
  const d = Math.floor(hours / 24), h = hours % 24;
  return d && h ? `${d}d ${h}h` : d ? `${d}d` : `${h}h`;
}
