/**
 * What a received row does when it breaks a "unique" rule here (docs/18 §9) — the same thing made on two nodes while
 * apart. Keyed by the unique index the database names in the error:
 * - merge: a category / unit / brand / … with the same name IS the same thing. The received uid becomes an alias of the
 *   row already here (sync_aliases), so the products and bills that point at it land on the local one. `match` finds
 *   that row: `t` = a row here, `r` = the received row (jsonb_populate_record of this table).
 * - rename: a SKU / customer code is only a label. The received row is applied with the code made unique here
 *   ("0005" → "0005-S2", the same every time it arrives) and listed on Conflicts to give it a proper code. Two products
 *   that are really one show as duplicates there too (Merge). A barcode or a username taken twice the same way.
 * - merge + newest: a price (or which layout a branch prints) has no name to tell two apart: the one changed last wins,
 *   the same on both nodes.
 * - merge + last: the same issue added on both with other settings: those of the row changed last, the same on both nodes.
 * - rename + clear: a scale PLU can't carry a suffix (the scale reads digits), so the received one is saved without it.
 */
export type Clash = { table: string; merge: string; /** column taken from the row changed last */ newest?: string; /** columns taken from the row changed last, where the name still gets its note */ last?: string[] } | { table: string; rename: string; label: string; clear?: true };

export const CLASHES: Record<string, Clash> = {
  categories_name_uq: { table: "categories", merge: "coalesce(t.parent_id, 0) = coalesce(r.parent_id, 0) and t.name = r.name" },
  brands_name_uq: { table: "brands", merge: "t.name = r.name" },
  brand_models_name_uq: { table: "brand_models", merge: "t.brand_id = r.brand_id and t.name = r.name" },
  // repair prices: the same name (or the same line of the ready-made list) added on two nodes is one
  repair_brands_name_uq: { table: "repair_brands", merge: "lower(t.name) = lower(r.name)" },
  repair_brands_seed_uq: { table: "repair_brands", merge: "t.seed_key = r.seed_key" },
  repair_models_name_uq: { table: "repair_models", merge: "t.brand_id = r.brand_id and t.category = r.category and lower(t.name) = lower(r.name)" },
  repair_models_seed_uq: { table: "repair_models", merge: "t.seed_key = r.seed_key" },
  repair_charge_types_name_uq: { table: "repair_charge_types", merge: "lower(t.name) = lower(r.name)", last: ["on_new_jobs", "used_for"] },
  repair_model_charges_uq: { table: "repair_model_charges", merge: "t.model_id = r.model_id and t.charge_type_id = r.charge_type_id and t.price_group_id is not distinct from r.price_group_id", newest: "amount" },
  repair_charge_defaults_uq: { table: "repair_charge_defaults", merge: "t.charge_type_id = r.charge_type_id and t.price_group_id is not distinct from r.price_group_id", newest: "amount" },
  units_short_name_uq: { table: "units", merge: "t.short_name = r.short_name" },
  tax_categories_name_uq: { table: "tax_categories", merge: "t.name = r.name" },
  tax_components_code_uq: { table: "tax_components", merge: "t.code = r.code" },
  price_groups_name_uq: { table: "price_groups", merge: "t.name = r.name" },
  customer_groups_name_uq: { table: "customer_groups", merge: "t.name = r.name" },
  ledgers_name_uq: { table: "ledgers", merge: "lower(t.name) = lower(r.name)" },
  payment_methods_code_uq: { table: "payment_methods", merge: "t.code = r.code" },
  kitchen_stations_name_uq: { table: "kitchen_stations", merge: "t.location_id is not distinct from r.location_id and t.name = r.name" },
  kitchen_cancel_reasons_uq: { table: "kitchen_cancel_reasons", merge: "t.code = r.code" },
  stock_adj_reasons_code_uq: { table: "stock_adjustment_reasons", merge: "t.code = r.code" },
  roles_name_uq: { table: "roles", merge: "t.name = r.name" },
  recipes_name_uq: { table: "recipes", merge: "t.name = r.name" },
  attribute_sets_name_uq: { table: "attribute_sets", merge: "t.name = r.name" },
  custom_field_defs_uq: { table: "custom_field_defs", merge: "t.entity = r.entity and t.key = r.key" },
  repair_layout_choices_uq: { table: "repair_layout_choices", merge: "t.kind = r.kind and coalesce(t.location_id, 0) = coalesce(r.location_id, 0)", newest: "layout_id" },
  // docs/27: one listing per category / product — the same listing made on two nodes is one
  ecom_category_listings_uq: { table: "ecom_category_listings", merge: "t.category_id = r.category_id" },
  ecom_product_listings_uq: { table: "ecom_product_listings", merge: "t.product_id = r.product_id" },
  // one question per job / bill: asked on two nodes while apart it is one
  feedback_source_uq: { table: "feedback", merge: "t.source = r.source and t.source_id = r.source_id" },
  // a branch's day started on two PCs while apart is one day, with the counts of the one changed last
  money_days_uq: { table: "money_days", merge: "t.location_id = r.location_id and t.day = r.day", last: ["status", "opened_at", "opened_by", "opening_expected", "opening_counted", "opening_note", "opening_payment_id", "closed_at", "closed_by", "checks", "denominations", "note", "closing_payment_id", "verified_at", "verified_by"] },
  products_sku_uq: { table: "products", rename: "sku", label: "SKU" },
  variations_sku_uq: { table: "variations", rename: "sku", label: "SKU" },
  contacts_code_uq: { table: "contacts", rename: "code", label: "Code" },
  variations_barcode_uq: { table: "variations", rename: "barcode", label: "Barcode" },
  variations_scale_plu_uq: { table: "variations", rename: "scale_plu", label: "Scale PLU", clear: true },
  users_username_uq: { table: "users", rename: "username", label: "Username" },
};

/** The postgres error of a unique rule broken: the index's name, else null. */
export function uniqueClash(e: unknown): string | null {
  const x = e as { code?: string; constraint_name?: string } | null;
  return x?.code === "23505" && x.constraint_name ? x.constraint_name : null;
}

/** The code a renamed row gets here: stable for the same row from the same node, so later copies land the same. */
export const renamed = (value: string, from: string) => `${value}-${from}`;
