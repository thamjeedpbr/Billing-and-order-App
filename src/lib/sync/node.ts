import type { Sql } from "postgres";

/**
 * Sync bookkeeping (docs/18 §B3a, drizzle/custom/0004_sync.sql). Every synced table has `uid` (global id) and
 * `origin_node`; a trigger logs each change in sync_changes. These tables stay on the node that has them:
 */
export const LOCAL_TABLES = [
  "sync_meta", "sync_changes", "sync_inbox", "sync_conflicts", "sync_aliases", "sync_links", "sync_peers", "permissions", "plans", "subscriptions", "subscription_payments", "tenant_databases",
  "login_directory", "business_addresses", "devices", "activation_keys", "licences", "jobs", "number_sequences", "print_jobs", "print_agents", "scale_jobs",
  "auth_audit", "stock_levels", "countries", "deduction_starter_rules", "ai_connections", "ai_tool_calls", "ai_write_claims", "oauth_clients", "oauth_codes", "store_api_keys", "store_api_errors",
  "ecom_customer_sessions", "ecom_otp_requests", "ecom_payment_accounts", "ecom_online_payments", "platform_settings",
  "log_databases", "log_outbox", "security_attempts", "database_sizes", "zatca_units", "zatca_documents", "zatca_attempts", "zatca_versions", "zatca_notices",
  // docs/31: WhatsApp is online only — chats stay on the website's database, the desktop reads them while online
  "wa_channels", "wa_conversations", "wa_messages",
  // docs/37 §12: UAE e-invoicing providers, our accounts (sealed keys) and each company's choice — website control DB only
  "einv_providers", "einv_accounts", "einv_assignments", "einv_usage", "einv_payments",
  // docs/38: a PC's backup places (its own sealed keys) and the files / copies on its disk
  "pc_backup_settings", "pc_backup_places", "pc_backup_files", "pc_backup_copies",
  // docs/18 §7h: the shop PC's own devices list and health samples
  "hub_devices", "hub_metrics",
  // docs/12 §6: the website's own file storage and backup settings for each business (sealed keys) — never on a PC
  "storage_configs", "backup_settings", "backup_targets", "backup_runs",
  // docs/40: companies moved to their shop PC — kept by the website only
  "offline_moves", "sync_closed",
  // docs/41 §8: guests' phones and who gets messages — the website sends them, a PC never does
  "guest_devices", "push_subscriptions", "order_pushes", "repair_pushes", "push_campaigns", "offer_sends",
] as const;

/** The website's databases. A PC's node is its licence series ("S1"…); "L" before it has one (development). */
export const WEB_NODE = "W";
export const UNLICENSED_NODE = "L";

export async function nodeOf(sql: Sql): Promise<string | null> {
  const [r] = await sql<{ v: string }[]>`select value as v from sync_meta where key = 'node'`;
  return r?.v ?? null;
}

/**
 * Set this database's node code. Rows made under the placeholder ("L") take the new code — they were never sent
 * anywhere. Rows made under another real code (a backup restored from a replaced PC) keep it: they belong to that node.
 */
export async function setNode(sql: Sql, code: string): Promise<void> {
  if (!/^[A-Z][A-Z0-9]{0,7}$/.test(code)) throw new Error(`bad node code ${code}`);
  await sql.begin(async (tx) => {
    const [cur] = await tx<{ v: string }[]>`select value as v from sync_meta where key = 'node' for update`;
    if (cur?.v === code) return;
    await tx`insert into sync_meta (key, value) values ('node', ${code}) on conflict (key) do update set value = excluded.value`;
    if (cur?.v === UNLICENSED_NODE) {
      const tables = await tx<{ t: string }[]>`select table_name as t from information_schema.columns where table_schema = 'public' and column_name = 'origin_node'`;
      // not a change to log (the rows go out with their new code on the first sync anyway); ledger guards off too.
      // Only ever on a PC's own database, where the app is the superuser.
      await tx.unsafe(`set local session_replication_role = replica`);
      for (const { t } of tables) await tx.unsafe(`update "${t}" set origin_node = $1 where origin_node = $2`, [code, UNLICENSED_NODE]);
    }
  });
}

/** For a database the website owns: node "W" unless it already has one. */
export async function ensureWebNode(sql: Sql): Promise<void> {
  await sql`insert into sync_meta (key, value) values ('node', ${WEB_NODE}) on conflict (key) do nothing`;
}

/** The repair price list, parents first: downloaded whole by a PC updated to 0110 (client.ts REFRESH 4). */
export const REPAIR_PRICE_TABLES = ["repair_brands", "repair_charge_types", "repair_models", "repair_model_charges"];
/** Issues with their items and default charges: again by a PC updated to 0111 (client.ts REFRESH 5). */
export const REPAIR_ISSUE_TABLES = ["repair_charge_types", "repair_charge_defaults"];
/** Job cards and stickers the shop arranged, parents first: downloaded by a PC updated to 0112 (client.ts REFRESH 6). */
export const REPAIR_LAYOUT_TABLES = ["repair_layouts", "repair_layout_versions", "repair_layout_choices"];
/** The QR menu, with the codes on the tables: downloaded by a PC updated to 0118 (client.ts REFRESH 11). */
export const QR_MENU_TABLES = ["tables_", "qr_menu_items", "qr_menu_categories", "qr_menu_slides", "qr_menu_designs"];
