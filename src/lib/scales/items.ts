import Decimal from "decimal.js";

/** docs/35 — one item as a scale holds it. Prices are strings (decimal math only; CLAUDE.md). */
export type ScaleItem = {
  variationId: number; productId: number;
  plu: string; name: string; sku: string; barcode: string | null;
  categoryId: number | null; category: string | null;
  /** price per kg (weighed) or per piece (counted), tax included — what the customer pays */
  price: string;
  weighed: boolean;
  shelfDays: number | null;
  tareG: number | null;
};

/** "Broiler" + "Alpha" → "Broiler - Alpha"; a single product's core item is just its name. */
export const scaleItemName = (product: string, variation: string | null | undefined) =>
  !variation || variation === "DEFAULT" ? product : `${product} - ${variation}`;

export const price2 = (v: Decimal.Value) => new Decimal(v || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
export const cents = (v: Decimal.Value) => new Decimal(v || 0).mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0);

/** What the scale must hold for this item; a change to any part means the scale needs it again. */
export function fingerprint(i: ScaleItem): string {
  return [i.name, price2(i.price), i.weighed ? "w" : "c", i.shelfDays ?? "", i.tareG ?? ""].join("|");
}
export const snapshotOf = (items: readonly ScaleItem[]) => Object.fromEntries(items.map((i) => [i.plu, fingerprint(i)]));

/** Against what the scale last took: items new or changed since, and codes the scale still holds that are gone here. */
export function pendingChanges(items: readonly ScaleItem[], sent: Record<string, string> | null | undefined) {
  const was = sent ?? {};
  const changed = items.filter((i) => was[i.plu] !== fingerprint(i));
  const here = new Set(items.map((i) => i.plu));
  const removed = Object.keys(was).filter((plu) => !here.has(plu));
  return { changed, removed, neverSent: Object.keys(was).length === 0 };
}

/** Digits only, no leading zeros ("00123" → "123"); null when not a code. */
export function normalisePlu(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  if (!/^\d{1,7}$/.test(s)) return null;
  return s.replace(/^0+(?=.)/, "");
}

/** The next free codes from `start`, skipping the ones in use. */
export function nextFreePlus(used: Iterable<string>, start: number, n: number): string[] {
  const taken = new Set([...used].map((u) => Number(u)));
  const out: string[] = [];
  for (let c = Math.max(1, start); out.length < n && c <= 9_999_999; c++) if (!taken.has(c)) out.push(String(c));
  return out;
}

/** Items a scale gets: in its categories (none chosen = all). */
export function itemsForScale(items: readonly ScaleItem[], categoryIds: readonly number[] | null | undefined) {
  if (!categoryIds?.length) return [...items];
  const want = new Set(categoryIds);
  return items.filter((i) => i.categoryId != null && want.has(i.categoryId));
}
