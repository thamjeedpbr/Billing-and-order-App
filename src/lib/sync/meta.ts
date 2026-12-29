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
 * An id column that points at a table only when another column says so (loyalty_entries.source_id is a bill when
 * source_type = 'document'). The row's uid travels beside it under `as`, and the receiver turns that into its own id;
 * the raw id still goes along for a receiver of an older version, and is never used by this one.
 */
export type TypedRef = { col: string; when: string; is: string; table: string; as: string };
export const TYPED_REFS: Record<string, TypedRef> = {
  loyalty_entries: { col: "source_id", when: "source_type", is: "document", table: "documents", as: "source_uid" },
  commission_entries: { col: "source_id", when: "source_type", is: "document", table: "documents", as: "source_uid" },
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
  for (const [t, ref] of Object.entries(TYPED_REFS)) if (tables.has(ref.table)) deps.get(t)?.add(ref.table);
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
