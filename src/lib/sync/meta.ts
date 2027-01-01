import type { Sql, TransactionSql } from "postgres";
import { LOCAL_TABLES } from "./node";

/**
 * What sync needs to know about the schema (docs/18 §B3b), read from the database's catalog so a new column or table
 * is picked up without code: each synced table's columns, which integer columns point at another table's row (foreign
 * keys + the references below that have no foreign key), and an order that puts parents before children.
 */
type Q = Sql | TransactionSql;

/** Columns that hold another row's id without a foreign key (see the Drizzle schema). Keep in step with it. */
export const EXTRA_REFS: Record<string, Record<string, string>> = {
  account_types: { parent_id: "account_types" },
  audit_logs: { business_id: "businesses", user_id: "users" },
  categories: { parent_id: "categories", processing_station_id: "kitchen_stations" },
  document_lines: { layer_id: "stock_layers", parent_line_id: "document_lines", recipe_group_id: "recipe_ingredient_groups", source_line_id: "document_lines" },
  documents: { delivery_person_id: "users", delivery_zone_id: "delivery_zones", parent_id: "documents", station_id: "kitchen_stations", table_id: "tables_", waiter_id: "users" },
  expense_categories: { parent_id: "expense_categories" },
  kitchen_stations: { printer_id: "printers" },
  kitchen_ticket_lines: { moved_to_ticket_line_id: "kitchen_ticket_lines" },
  kitchen_tickets: { moved_from_ticket_id: "kitchen_tickets" },
  locations: { default_price_group_id: "price_groups", default_station_id: "kitchen_stations" },
  payment_accounts: { created_by: "users" },
  payments: { cash_register_id: "cash_registers", refund_of_payment_id: "payments", voucher_id: "money_vouchers" },
  printers: { print_agent_id: "print_agents" },
  products: { processing_station_id: "kitchen_stations", stock_from_variation_id: "variations" },
  units: { base_unit_id: "units" },
  users: { default_station_id: "kitchen_stations" },
};

/** Text columns holding ledger keys ("contact:12:c", "account:3", …; lib/accounts/chart.ts): the id inside is translated. */
export const KEY_COLUMNS: Record<string, string[]> = { payments: ["ledger_key"], journal_lines: ["dr_key", "cr_key"] };
/** The table behind each ledger-key kind that carries a row id. */
export const KEY_TABLES: Record<string, string> = { contact: "contacts", account: "payment_accounts", ledger: "ledgers", staff: "users", expense: "expense_categories" };

/**
 * A column holding another row's id that has no foreign key and is not in EXTRA_REFS: which table it points at can depend
 * on another column (loyalty_entries.source_id is a bill when source_type = 'document'; attachments.entity_id is a repair
 * job, a contact, … by `entity`). The row's uid travels beside the raw id under `as`, and the receiver turns that into its
 * own id. The raw id still goes along for a receiver of an older version, and is never used by this one (links.ts).
 *
 * A new such column belongs here and not in EXTRA_REFS, whose uid sits in the column itself: PCs on an older version
 * would send a raw number there, and the row would be refused. tests/sync-links.test.ts fails for a column in no list.
 */
export type TypedRef = {
  col: string;
  /** the wire field that carries the uid */
  as: string;
  /** the table, or by the value of column `when`: the table for each value (a value not listed is no link) */
  to: string | Record<string, string>;
  when?: string;
  /** a row whose target isn't here yet waits for it (always so for a column that can't be empty); else it lands without the link, which is filled in later */
  wait?: true;
  /** these columns are the same on both rows: a check on ids left by older versions */
  match?: string[];
  /** set after the row was made, maybe on another node (LINKS repair, links.ts linkPage) */
  later?: true;
  /** rows from before this was sent are left as they are (not worth sending the whole table again) */
  newOnly?: true;
};
const DOC = "documents", USER = "users";
export const TYPED_REFS: Record<string, TypedRef[]> = {
  loyalty_entries: [{ col: "source_id", as: "source_uid", when: "source_type", to: { document: DOC, payment: "payments" }, wait: true }],
  commission_entries: [{ col: "source_id", as: "source_uid", when: "source_type", to: { document: DOC }, wait: true }],
  attachments: [{ col: "entity_id", as: "entity_uid", when: "entity", to: { repair_job: "repair_jobs", used_device: "product_serials", rental: "rental_orders", contact: "contacts", rental_booking: "rental_bookings", purchase: DOC, staff: USER, staff_document: "staff_documents" } }],
  video_evidence: [{ col: "entity_id", as: "entity_uid", when: "entity", to: { repair_job: "repair_jobs", used_device: "product_serials", rental: "rental_orders" } }],
  feedback: [{ col: "source_id", as: "source_uid", when: "source", to: { repair: "repair_jobs", rental: "rental_orders", used_device: "product_serials", sale: DOC } }],
  payments: [{ col: "ref_id", as: "ref_uid", when: "ref_type", to: { repair_job: "repair_jobs", rental: "rental_orders", investment_deal: "investment_deals" } }],
  // the Activity report opens the record from it (services/reports/activity.ts); a kind not listed keeps its raw id and has no link there
  audit_logs: [{ col: "entity_id", as: "entity_uid", when: "entity", newOnly: true, to: {
    sale: DOC, sale_return: DOC, sales_order: DOC, purchase: DOC, purchase_return: DOC, expense: DOC, stock_transfer: DOC, stock_adjustment: DOC, production: DOC, opening_stock: DOC,
    contact: "contacts", product: "products", user: USER, staff: USER, business: "businesses", location: "locations", repair_job: "repair_jobs", rental: "rental_orders", used_device: "product_serials",
    product_serial: "product_serials", payment: "payments", journal: "journals", ledger: "ledgers", production_plan: "production_plans", staff_document: "staff_documents", staff_settlement: "staff_settlements",
    payroll_run: "payroll_runs", investor: "investors", investment_deal: "investment_deals", cash_register: "cash_registers", fixed_asset: "fixed_assets", feedback: "feedback", role: "roles", trip: "trips", lane: "lanes",
  } }],
  repair_jobs: [{ col: "reopened_from_job_id", as: "reopened_from_job_uid", to: "repair_jobs" }],
  staff_documents: [{ col: "replaced_by_id", as: "replaced_by_uid", to: "staff_documents", match: ["user_id", "document_type_id"], later: true }],
  rental_bookings: [{ col: "swapped_to_booking_id", as: "swapped_to_booking_uid", to: "rental_bookings", match: ["rental_id"], later: true }],
  print_templates: [{ col: "created_by", as: "created_by_uid", to: USER }],
  print_template_versions: [{ col: "saved_by", as: "saved_by_uid", to: USER }],
  repair_layouts: [{ col: "created_by", as: "created_by_uid", to: USER }],
  repair_layout_versions: [{ col: "saved_by", as: "saved_by_uid", to: USER }],
  qr_menu_slides: [{ col: "link_ref", as: "link_uid", when: "link_type", to: { category: "categories", product: "products" } }],
  ecom_banners: [{ col: "link_ref", as: "link_uid", when: "link_type", to: { category: "categories", product: "products" } }],
};

/**
 * Ids inside a json (or list) column. `path`: the keys to the id, `[]` = every item of a list, `*` = every key. The uids
 * travel beside the column in `<col>_uids` ({ "receipts/0/by": uid }); the column itself goes as it is, like TYPED_REFS.
 * `to` by prefix: "allowance:12" holds an id after its prefix. `only`: the item the id sits in must have this field.
 */
export type JsonRef = { path: string[]; to: string | Record<string, string>; only?: { field: string; is: string }; later?: true };
const at = (path: string, to: JsonRef["to"], more: Partial<JsonRef> = {}): JsonRef => ({ path: path.split("."), to, ...more });
const later = { later: true } as const;
export const JSON_REFS: Record<string, Record<string, JsonRef[]>> = {
  documents: { meta: [
    at("toLocationId", "locations"), at("reasonId", "stock_adjustment_reasons"), at("registerId", "cash_registers"), at("recipeId", "recipes"), at("primaryVariationId", "variations"),
    at("planId", "production_plans"), at("payrollRunId", "payroll_runs"), at("payrollLineId", "payroll_lines"), at("payrollEmployerRuleId", "hr_deduction_rules"), at("staffBenefitId", "staff_benefits"),
    at("voucherId", "money_vouchers"), at("settlementId", "staff_settlements"), at("rentalId", "rental_orders"), at("usedDeviceSerialId", "product_serials"), at("creditJournalId", "journals"),
    at("investmentDealId", "investment_deals"), at("revisionOf", DOC), at("paymentIds.[]", "payments"), at("walletPaid.[].paymentId", "payments"), at("heldBack.[].paymentId", "payments"),
    at("usedReturn.serialId", "product_serials"), at("usedReturn.walletPaymentId", "payments"), at("priceEdits.[].by", USER), at("print.*.templateId", "print_templates"),
    // put on the bill afterwards, where the goods arrive or the bills are joined
    at("mergedInto.id", DOC, later), at("mergedFrom.[].id", DOC, later), at("receivedBy", USER, later), at("discrepancies.[].lineId", "document_lines", later),
    at("receipts.[].by", USER, later), at("receipts.[].lines.[].lineId", "document_lines", later), at("addressSaved", "contact_addresses", later),
  ] },
  businesses: { settings: [
    at("registeredLocationId", "locations", later), at("rental.fleetLocationIds.[]", "locations", later), at("ecommerce.locationId", "locations", later),
    at("hrBank.labourPaperTypeId", "hr_document_types", later), at("hrBank.idPaperTypeId", "hr_document_types", later), at("labelUses.*", "label_templates", later), at("feedback.lowRating.assignTo", USER, later),
  ] },
  // set after both the shop and its accounts exist, and an account points back at its shop
  locations: { default_payment_accounts: [at("methods.[].methodId", "payment_methods", later), at("methods.[].accountId", "payment_accounts", later)] },
  repair_jobs: { qc: [at("by", USER, later), at("signedBy", USER, later)], pickup: [at("riderId", USER, later)] },
  used_device_details: { checks: [at("wiped.by", USER, later), at("stolenChecked.by", USER, later)] },
  loyalty_entries: { rate_snapshot: [at("rules.[].id", "loyalty_rules"), at("rules.[].categoryId", "categories"), at("rules.[].subCategoryId", "categories")] },
  rental_orders: { delivery: [at("taxCategoryId", "tax_categories")] },
  qr_menu_items: { hidden_variation_ids: [at("[]", "variations", later)], sold_out_variations: [at("[].id", "variations", later)] },
  scale_devices: { category_ids: [at("[]", "categories", later)] },
  hr_deduction_rules: {
    base_parts: [at("[]", { "allowance:": "hr_benefit_types" }, later)],
    conditions: [at("[].value.[]", "locations", { only: { field: "field", is: "location" }, later: true })],
  },
  payroll_lines: { breakdown: [at("[].ref", { "allowance:": "hr_benefit_types", "rule:": "hr_deduction_rules" })] },
  staff_settlements: { lines: [at("[].documentId", DOC)] },
};

/**
 * Columns that stay on their node: a PC's own copy of a password hash (set at its first online sign-in), and the super
 * admin flag — platform rights are given on the website only, never by a received row.
 */
export const LOCAL_COLUMNS: Record<string, string[]> = { users: ["password_hash", "is_super_admin"] };

/** Columns a received row can fill in but never change once set here: a user's sign-in identity. */
export const KEEP_COLUMNS: Record<string, string[]> = { users: ["auth_user_id"] };

/** Columns only the website sets: a PC receives them, and what it sends back for them is not used (a shop turned off in Super admin). */
export const WEBSITE_COLUMNS: Record<string, string[]> = { locations: ["switched_off"] };

/**
 * Reference tables that stay on each node but hold the same rows with the same ids everywhere (filled by migration):
 * a column pointing at one travels as its plain id. Without this a business's country_id was dropped on the way to a
 * PC (countries is local), and the PC showed the business as Indian.
 */
export const SAME_ID_TABLES = new Set(["countries"]);

/** Facts that are never changed once written (the stock ledger): received copies are inserted, never updated. */
export const APPEND_ONLY = new Set(["stock_movements"]);

export type Ref = { col: string; table: string; local: boolean };
export type TableMeta = { name: string; columns: string[]; notNull: Set<string>; refs: Ref[] };
export type SyncMeta = { tables: Map<string, TableMeta>; order: string[] };

const LOCAL = new Set<string>(LOCAL_TABLES);

export async function readMeta(sql: Q): Promise<SyncMeta> {
  const synced = new Set((await sql<{ t: string }[]>`select c.relname as t from pg_trigger g join pg_class c on c.oid = g.tgrelid where g.tgname = 'sync_capture'`).map((r) => r.t));
  const cols = await sql<{ t: string; c: string; nn: boolean; gen: boolean }[]>`
    select table_name as t, column_name as c, is_nullable = 'NO' as nn, (is_generated = 'ALWAYS' or column_name = 'id') as gen
    from information_schema.columns where table_schema = 'public' order by table_name, ordinal_position`;
  // single-column foreign keys onto an id column
  const fks = await sql<{ t: string; c: string; ref: string }[]>`
    select cl.relname as t, a.attname as c, rc.relname as ref
    from pg_constraint k join pg_class cl on cl.oid = k.conrelid join pg_class rc on rc.oid = k.confrelid
    join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
    join pg_attribute ra on ra.attrelid = k.confrelid and ra.attnum = k.confkey[1]
    where k.contype = 'f' and array_length(k.conkey, 1) = 1 and ra.attname = 'id'`;
  const tables = new Map<string, TableMeta>();
  for (const r of cols) {
    if (!synced.has(r.t)) continue;
    const m = tables.get(r.t) ?? { name: r.t, columns: [], notNull: new Set<string>(), refs: [] };
    if (!r.gen && !LOCAL_COLUMNS[r.t]?.includes(r.c)) m.columns.push(r.c);
    if (r.nn) m.notNull.add(r.c);
    tables.set(r.t, m);
  }
  for (const m of tables.values()) {
    const refs = new Map<string, string>();
    for (const f of fks) if (f.t === m.name && !SAME_ID_TABLES.has(f.ref)) refs.set(f.c, f.ref);
    for (const [c, ref] of Object.entries(EXTRA_REFS[m.name] ?? {})) if (m.columns.includes(c)) refs.set(c, ref);
    if (m.columns.includes("business_id")) refs.set("business_id", "businesses");
    m.refs = [...refs].map(([col, table]) => ({ col, table, local: LOCAL.has(table) || !tables.has(table) }));
  }
  return { tables, order: parentsFirst(tables) };
}

/** Tables ordered so that a table comes after the tables it points at (cycles / self references: kept in name order). */
function parentsFirst(tables: Map<string, TableMeta>): string[] {
  const deps = new Map([...tables.values()].map((m) => [m.name, new Set(m.refs.filter((r) => !r.local && r.table !== m.name).map((r) => r.table))]));
  // a typed link the row waits for, too (an optional one is filled in when its target comes: links.ts)
  for (const [t, refs] of Object.entries(TYPED_REFS)) for (const ref of refs) {
    if (!ref.wait && !tables.get(t)?.notNull.has(ref.col)) continue;
    for (const to of typeof ref.to === "string" ? [ref.to] : Object.values(ref.to)) if (to !== t && tables.has(to)) deps.get(t)?.add(to);
  }
  const out: string[] = [];
  const done = new Set<string>();
  while (out.length < tables.size) {
    const ready = [...deps].filter(([t, d]) => !done.has(t) && [...d].every((x) => done.has(x))).map(([t]) => t).sort();
    // a cycle: take the table with the fewest missing parents (its rows wait in the inbox until the parent arrives)
    const next = ready.length ? ready : [[...deps].filter(([t]) => !done.has(t)).sort((a, b) => [...a[1]].filter((x) => !done.has(x)).length - [...b[1]].filter((x) => !done.has(x)).length || a[0].localeCompare(b[0]))[0]![0]];
    for (const t of next) { out.push(t); done.add(t); }
  }
  return out;
}
