import Decimal from "decimal.js";
import type { VatCat } from "./ubl";

/**
 * Fit a bill's amounts into ZATCA's arithmetic so the invoice says what the customer paid (docs/modules/
 * tax-and-invoice-templates.md §ZATCA › Totals).
 *
 * The bill stores VAT-inclusive line totals (4 places) and a VAT worked out per line; ZATCA recomputes VAT per category
 * from the 2-place taxable total (BR-S-09) and checks every sum. Taking the bill's net prices as they are drifts by a
 * cent or more (15.00 paid became 15.01). So per VAT category the 2-place inclusive total T is kept, and the taxable
 * total X is chosen so that X + round(X × rate) = T; the lines and charges share X in proportion.
 *
 * Shipping and other charges have no VAT of their own on the bill: they follow the principal supply (KSA VAT rules), so
 * they take the category of the bill's largest category and the VAT inside them is shown. Round-off goes to
 * PayableRoundingAmount (ubl.ts).
 */
/**
 * `supply`: which supply the line belongs to when the principal one is picked — the bill's own grouping
 * (services/documents.ts computeTotals: a taxed rate, or each untaxed tax category on its own), so the charges carry
 * the same VAT in the XML as in the books. Without it the XML category is used.
 */
export type FitItem<C extends string = VatCat> = { inc: Decimal.Value; cat: C; rate: Decimal.Value; code?: string | null; reason?: string | null; supply?: string };
export type FitCharge = { reason: string; reasonCode?: string; inc: Decimal.Value };
export type FittedCharge<C extends string = VatCat> = { reason: string; reasonCode?: string; net: Decimal; cat: C; rate: Decimal; code?: string | null; exemptionReason?: string | null };

const D = (v: Decimal.Value) => new Decimal(v);
const r2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const vat = (x: Decimal, rate: Decimal) => r2(x.times(rate).div(100));

/** The 2-place taxable total X with X + round(X × rate) = T, or the nearest when none exists. */
export function taxableFor(total: Decimal, rate: Decimal): Decimal {
  const x0 = r2(total.div(rate.div(100).plus(1)));
  for (const d of [0, -0.01, 0.01, -0.02, 0.02]) {
    const x = x0.plus(d);
    if (x.gte(0) && x.plus(vat(x, rate)).eq(total)) return x;
  }
  return x0;
}

/** Also the UAE's PINT AE (services/pint-ae.ts), whose categories are its own (`C`). */
export function fitBill<C extends string = VatCat>(items: FitItem<C>[], charges: FitCharge[]): { nets: Decimal[]; charges: FittedCharge<C>[] } {
  const key = (i: FitItem<C>) => `${i.cat}|${D(i.rate).toFixed(2)}|${i.code ?? ""}`;
  const groups = new Map<string, { idx: number[]; sum: Decimal }>();
  items.forEach((it, i) => { const g = groups.get(key(it)) ?? { idx: [], sum: D(0) }; g.idx.push(i); g.sum = g.sum.plus(it.inc); groups.set(key(it), g); });
  // the principal supply: the one with the largest value takes the charges (picked as the bill picks it, then mapped to
  // the XML category its lines are in)
  const supplies = new Map<string, { first: number; sum: Decimal }>();
  items.forEach((it, i) => { const k = it.supply ?? key(it); const g = supplies.get(k) ?? { first: i, sum: D(0) }; g.sum = g.sum.plus(it.inc); supplies.set(k, g); });
  const top = [...supplies.values()].sort((a, b) => b.sum.cmp(a.sum))[0];
  const principal = top ? [key(items[top.first]!)] : undefined;
  const live = charges.filter((c) => D(c.inc).gt(0));
  const nets: Decimal[] = items.map(() => D(0));
  const fitted: FittedCharge<C>[] = [];
  for (const [k, g] of groups) {
    const first = items[g.idx[0]!]!;
    const rate = D(first.rate);
    const mine = principal && k === principal[0] ? live : [];
    const total = r2(g.sum.plus(mine.reduce((a, c) => a.plus(c.inc), D(0))));
    const x = rate.isZero() ? total : taxableFor(total, rate);
    const share = (inc: Decimal.Value) => (rate.isZero() ? r2(D(inc)) : r2(D(inc).div(rate.div(100).plus(1))));
    let used = D(0);
    for (const c of mine) {
      const net = share(c.inc); used = used.plus(net);
      fitted.push({ reason: c.reason, reasonCode: c.reasonCode, net, cat: first.cat, rate, code: first.code ?? null, exemptionReason: first.reason ?? null });
    }
    for (const i of g.idx) { nets[i] = share(items[i]!.inc); used = used.plus(nets[i]!); }
    // the cent left over goes to the largest line of the group
    const diff = x.minus(used);
    if (!diff.isZero()) {
      const big = g.idx.reduce((a, b) => (D(items[b]!.inc).gt(items[a]!.inc) ? b : a), g.idx[0]!);
      nets[big] = Decimal.max(nets[big]!.plus(diff), 0);
    }
  }
  return { nets, charges: fitted };
}
