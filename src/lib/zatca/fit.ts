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
export type FitItem = { inc: Decimal.Value; cat: VatCat; rate: Decimal.Value; code?: string | null; reason?: string | null };
export type FitCharge = { reason: string; reasonCode?: string; inc: Decimal.Value };
export type FittedCharge = { reason: string; reasonCode?: string; net: Decimal; cat: VatCat; rate: Decimal; code?: string | null; exemptionReason?: string | null };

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

export function fitBill(items: FitItem[], charges: FitCharge[]): { nets: Decimal[]; charges: FittedCharge[] } {
  const key = (i: FitItem) => `${i.cat}|${D(i.rate).toFixed(2)}|${i.code ?? ""}`;
  const groups = new Map<string, { idx: number[]; sum: Decimal }>();
  items.forEach((it, i) => { const g = groups.get(key(it)) ?? { idx: [], sum: D(0) }; g.idx.push(i); g.sum = g.sum.plus(it.inc); groups.set(key(it), g); });
  // the principal supply: the category with the largest value takes the charges
  const principal = [...groups.entries()].sort((a, b) => b[1].sum.cmp(a[1].sum))[0];
  const live = charges.filter((c) => D(c.inc).gt(0));
  const nets: Decimal[] = items.map(() => D(0));
  const fitted: FittedCharge[] = [];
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
