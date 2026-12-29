/**
 * Which records an edit made apart is put to a person for (docs/18 §7g), and the fields that never count as a
 * difference: bookkeeping columns, and on a bill the money others may record on it (paid total, status, meta).
 * Bills only clash after one was taken over from its PC, or re-pointed by a customer merge.
 */
export const REVIEWED: Record<string, string[]> = {
  products: [], variations: [], variation_prices: [], contacts: [], contact_addresses: [],
  categories: [], brands: [], brand_models: [], units: [], price_groups: [], customer_groups: [], tax_categories: [], tax_components: [], payment_methods: [],
  // the category of a copied model is worked out on each node: not worth a question
  repair_brands: ["seed_key"], repair_models: ["seed_key", "category"], repair_charge_types: ["sort_order"], repair_model_charges: [], repair_charge_defaults: [],
  documents: ["paid_total", "payment_status", "meta", "finalised_at"],
};
export const REVIEW_SKIP = ["uid", "origin_node", "created_at", "updated_at"];

const ISO = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/;
/** The same value on two databases: null = missing; a time written in two time zones is one time. */
export function same(a: unknown, b: unknown): boolean {
  if (a == null || b == null) return a == null && b == null;
  if (typeof a === "object" || typeof b === "object") return JSON.stringify(a) === JSON.stringify(b);
  const x = String(a), y = String(b);
  if (x === y) return true;
  return ISO.test(x) && ISO.test(y) && Date.parse(x) === Date.parse(y);
}
