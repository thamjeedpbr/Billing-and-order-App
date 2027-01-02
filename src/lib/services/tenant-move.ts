import "server-only";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import { getControlDb } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { migrateDatabase } from "@/lib/db/migrate";
import { AppError } from "@/lib/errors";
import { VIA_PARENT } from "@/lib/db/scope";
import { seedPermissionRegistry } from "./provision";
import { addToDirectory, changeTenantAddress, checkDatabase, directAddressError, markTenant, prefixPublicLinks, recordTenant, tlsFor } from "./tenants";
import { open } from "@/lib/db/secret-box";
import { logPlatform } from "@/lib/db/log";

/**
 * D2 (docs/20 §6): one business's rows, out of the control database. Used to move a business into its own database
 * and to export it as a file. Every table is accounted for — rows with the business's id, rows reached through their
 * parent, or tables that stay in the control database — and an unknown table stops the run, so a table added later can
 * never be left behind silently.
 */
const s = schema;
const connect = (url: string) => postgres(url, { prepare: false, max: 1, connect_timeout: 15, onnotice: () => {}, ssl: tlsFor(url) });

/** Platform tables: they stay in the control database (the permission registry is re-seeded in the new one). */
const CONTROL_ONLY = new Set(["permissions", "plans", "subscriptions", "subscription_payments", "tenant_databases", "login_directory", "business_addresses", "devices", "activation_keys", "licences",
  // sync bookkeeping is per database: the new database starts its own change log
  "sync_meta", "sync_changes", "sync_inbox", "sync_conflicts", "sync_aliases", "sync_links", "sync_peers",
  // the country master: every database gets the same rows (same ids) from its migrations
  "countries",
  // Super admin › Payroll rules: the countries' starter deduction rules, read from the control database only
  // (services/deductions.ts starterRules); a business keeps its own copies in deduction_rules, which move with it
  "deduction_starter_rules",
  // the AI connector (docs/26): tokens are looked up here before any business database is chosen — never moved,
  // never deleted with the moved rows, never in an export file (token hashes)
  "ai_connections", "ai_tool_calls", "ai_write_claims", "oauth_clients", "oauth_codes",
  // the Store API's keys (docs/27): looked up here, by hash, before any business database is chosen
  "store_api_keys", "store_api_errors",
  // sign-in codes (docs/27 §6): found by WhatsApp's message id before any business database is chosen
  "ecom_otp_requests",
  // the platform's own integration settings (docs/27 §7e): control database only
  "platform_settings",
  // the log database addresses (docs/29): control database only
  "log_databases", "database_sizes",
  // where backups go (docs/31 §A2): sealed keys and passphrases stay here, never in an export or a backup file
  "backup_targets",
  // UAE e-invoicing providers (docs/37 §12): the provider list, our accounts with sealed keys, each company's choice
  "einv_providers", "einv_accounts", "einv_assignments", "einv_usage", "einv_payments",
  // docs/31 — the WhatsApp number connected by Super admin: the webhook finds the business through it (chats move with the business)
  "wa_channels",
  // docs/40 — moves to a shop PC are recorded by the platform; "closed here" belongs to a database, not to the business
  "offline_moves", "sync_closed"]);

export type TablePlan = { table: string; columns: string[]; where: string };

/** For every table in the source database: which of its rows belong to business `bid`. */
export async function businessTables(sql: postgres.Sql, bid: number): Promise<TablePlan[]> {
  const cols = await sql<{ t: string; c: string }[]>`select table_name as t, column_name as c from information_schema.columns
    where table_schema = 'public' and table_name in (select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE') order by table_name, ordinal_position`;
  const byTable = new Map<string, string[]>();
  for (const r of cols) byTable.set(r.t, [...(byTable.get(r.t) ?? []), r.c]);
  const plan: TablePlan[] = [];
  for (const [table, columns] of byTable) {
    if (CONTROL_ONLY.has(table)) continue;
    const where = VIA_PARENT[table] ?? (columns.includes("business_id") ? "business_id = $b" : null);
    if (!where) throw new AppError(`Table "${table}" is not mapped to a business — add it to tenant-move.ts before moving businesses`);
    plan.push({ table, columns, where: where.replaceAll("$b", String(Math.trunc(bid))) });
  }
  return plan;
}

/** Only one of the two addresses is opened for the move, so both are looked at here (services/tenants.ts). */
function refuseDirectAddress(url: string, directUrl: string | null) {
  const main = directAddressError(url);
  if (main) throw new AppError(main, "databaseUrl");
  const direct = directUrl ? directAddressError(directUrl) : null;
  if (direct) throw new AppError(direct, "directUrl");
}

const q = (n: string) => `"${n.replace(/"/g, '""')}"`;

/**
 * Move a business that lives in the control database into the PostgreSQL database at `url` (empty). The business is
 * frozen while it moves (its users see "being set up"), rows are copied with COPY in one transaction, counts are checked
 * table by table, and only then does the directory point at the new database. The old rows stay in the control
 * database until removed on purpose (removeMovedRows).
 */
export async function moveBusiness(bid: number, url: string, directUrl: string | null) {
  const control = await getControlDb();
  const [b] = await control.select({ id: s.businesses.id }).from(s.businesses).where(eq(s.businesses.id, bid));
  if (!b) throw new AppError("Business not found");
  if ((await control.select({ id: s.tenantDatabases.businessId }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, bid))).length) throw new AppError("This business already has its own database");
  refuseDirectAddress(url, directUrl);
  const check = await checkDatabase(directUrl ?? url);
  if (!check.ok) throw new AppError(check.error, "databaseUrl");
  if (!check.fresh) throw new AppError("Use an empty database for the move", "databaseUrl");

  await recordTenant(bid, "cloud", url, directUrl); // status provisioning: the business is paused from here
  const src = connect(process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL!);
  const dst = connect(directUrl ?? url);
  try {
    await migrateDatabase(dst);
    await seedPermissionRegistry(drizzle(dst, { schema, casing: "snake_case" }) as never);
    const plan = await businessTables(src, bid);
    const dstCols = new Map((await dst<{ t: string; c: string[] }[]>`select table_name as t, array_agg(column_name::text) as c from information_schema.columns where table_schema = 'public' group by 1`).map((r) => [r.t, new Set(r.c)]));
    const counts: Record<string, number> = {};
    await dst.begin(async (tx) => {
      await tx.unsafe("set local session_replication_role = replica"); // FKs / ledger guards off while loading
      // the permission registry was just seeded; everything else starts empty (a retry leaves nothing behind either)
      for (const t of plan) {
        if (!dstCols.has(t.table)) throw new AppError(`Table "${t.table}" is missing in the new database`);
        const cols = t.columns.filter((c) => dstCols.get(t.table)!.has(c));
        const list = cols.map(q).join(", ");
        const [{ n }] = await src.unsafe<{ n: number }[]>(`select count(*)::int as n from ${q(t.table)} where ${t.where}`) as unknown as [{ n: number }];
        counts[t.table] = n;
        if (!n) continue;
        const out = await src.unsafe(`copy (select ${list} from ${q(t.table)} where ${t.where}) to stdout`).readable();
        const into = await tx.unsafe(`copy ${q(t.table)} (${list}) from stdin`).writable();
        await new Promise<void>((resolve, reject) => { out.on("error", reject); into.on("error", reject); into.on("finish", () => resolve()); out.pipe(into); });
      }
      // identity columns continue after the copied ids
      const ids = await tx<{ t: string; c: string }[]>`select table_name as t, column_name as c from information_schema.columns where table_schema = 'public' and is_identity = 'YES'`;
      for (const { t, c } of ids) await tx.unsafe(`select setval(pg_get_serial_sequence('${q(t)}', '${c}'), coalesce((select max(${q(c)}) from ${q(t)}), 0) + 1, false)`);
      // links shared before the move had no business in them: from here they must, to find this database
      await prefixPublicLinks(tx);
      // check before anything points at it
      for (const t of plan) {
        const [{ n }] = await tx.unsafe<{ n: number }[]>(`select count(*)::int as n from ${q(t.table)}`) as unknown as [{ n: number }];
        if (n !== counts[t.table]) throw new AppError(`Copy check failed for ${t.table}: ${counts[t.table]} rows in, ${n} in the new database`);
      }
    });
    const [{ v }] = await dst<{ v: number }[]>`select count(*)::int as v from drizzle.__drizzle_migrations` as unknown as [{ v: number }];
    await markTenant(bid, "ready", v, null);
    // every login of the business now opens the new database
    const logins = await control.select({ authUserId: s.users.authUserId }).from(s.users).where(eq(s.users.businessId, bid));
    for (const l of logins) if (l.authUserId) await addToDirectory(l.authUserId, bid); // staff without a sign-in have no login to list
    await logPlatform(control, { businessId: bid, userId: null, entity: "tenant_database", entityId: bid, action: "moved", changes: { host: new URL(url).host, tables: Object.keys(counts).length, rows: Object.values(counts).reduce((a, n) => a + n, 0) } });
    return { tables: Object.keys(counts).length, rows: Object.values(counts).reduce((a, n) => a + n, 0) };
  } catch (e) {
    // back to the control database, as it was — the business is usable again at once
    await control.delete(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, bid)).catch(() => {});
    throw e instanceof AppError ? e : new AppError(`Move failed — the business stays where it was: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await src.end({ timeout: 5 }).catch(() => {});
    await dst.end({ timeout: 5 }).catch(() => {});
  }
}

/**
 * docs/29 §5a — a business that already has its own database, into a new (bigger) empty one: the business is paused,
 * every table is copied whole in one transaction, counts are checked table by table, and only then does the business
 * open the new address. The old database is left as it was (remove it at the provider once you are happy).
 * Not while PCs work straight on the database (setup D): their login points at the old one.
 */
export async function moveToNewDatabase(bid: number, url: string, directUrl: string | null) {
  const control = await getControlDb();
  const [t] = await control.select().from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, bid));
  if (t?.kind !== "cloud" || !t.urlSealed) throw new AppError("Only a business with its own cloud database — use Move to its own database first");
  if (t.status !== "ready") throw new AppError("Its database must be ready (up to date) first");
  if (t.deviceUrlSealed) throw new AppError("PCs work straight on this database (setup D). Remove their database login first, move, then give them a new one.");
  refuseDirectAddress(url, directUrl);
  const check = await checkDatabase(directUrl ?? url);
  if (!check.ok) throw new AppError(check.error, "databaseUrl");
  if (!check.fresh) throw new AppError("Use an empty database for the move", "databaseUrl");
  const fromUrl = await open(t.directUrlSealed ?? t.urlSealed);
  if (new URL(fromUrl).host === new URL(directUrl ?? url).host && new URL(fromUrl).pathname === new URL(directUrl ?? url).pathname) throw new AppError("That is the database it is in now", "databaseUrl");

  // paused: its screens show "being set up" until the move ends either way
  await control.update(s.tenantDatabases).set({ status: "provisioning", updatedAt: new Date() }).where(eq(s.tenantDatabases.businessId, bid));
  const src = connect(fromUrl);
  const dst = connect(directUrl ?? url);
  try {
    await migrateDatabase(dst);
    const tables = await src<{ t: string; c: string[] }[]>`select c.table_name as t, array_agg(c.column_name::text order by c.ordinal_position) as c from information_schema.columns c
      join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name and tb.table_type = 'BASE TABLE'
      where c.table_schema = 'public' group by 1 order by 1`;
    const dstCols = new Map((await dst<{ t: string; c: string[] }[]>`select table_name as t, array_agg(column_name::text) as c from information_schema.columns where table_schema = 'public' group by 1`).map((r) => [r.t, new Set(r.c)]));
    const counts: Record<string, number> = {};
    await dst.begin(async (tx) => {
      await tx.unsafe("set local session_replication_role = replica");
      for (const { t: table, c } of tables) {
        if (!dstCols.has(table)) throw new AppError(`Table "${table}" is missing in the new database`);
        const list = c.filter((x) => dstCols.get(table)!.has(x)).map(q).join(", ");
        await tx.unsafe(`delete from ${q(table)}`); // what the migrations seeded (countries, …) comes across from the old one
        const [{ n }] = await src.unsafe<{ n: number }[]>(`select count(*)::int as n from ${q(table)}`) as unknown as [{ n: number }];
        counts[table] = n;
        if (!n) continue;
        const out = await src.unsafe(`copy (select ${list} from ${q(table)}) to stdout`).readable();
        const into = await tx.unsafe(`copy ${q(table)} (${list}) from stdin`).writable();
        await new Promise<void>((resolve, reject) => { out.on("error", reject); into.on("error", reject); into.on("finish", () => resolve()); out.pipe(into); });
      }
      const ids = await tx<{ t: string; c: string }[]>`select table_name as t, column_name as c from information_schema.columns where table_schema = 'public' and is_identity = 'YES'`;
      for (const { t: table, c } of ids) await tx.unsafe(`select setval(pg_get_serial_sequence('${q(table)}', '${c}'), coalesce((select max(${q(c)}) from ${q(table)}), 0) + 1, false)`);
      for (const { t: table } of tables) {
        const [{ n }] = await tx.unsafe<{ n: number }[]>(`select count(*)::int as n from ${q(table)}`) as unknown as [{ n: number }];
        if (n !== counts[table]) throw new AppError(`Copy check failed for ${table}: ${counts[table]} rows in, ${n} in the new database`);
      }
    });
    const [{ v }] = await dst<{ v: number }[]>`select count(*)::int as v from drizzle.__drizzle_migrations` as unknown as [{ v: number }];
    await changeTenantAddress(bid, url, directUrl);
    await markTenant(bid, "ready", v, null);
    const rows = Object.values(counts).reduce((a, n) => a + n, 0);
    await logPlatform(control, { businessId: bid, userId: null, entity: "tenant_database", entityId: bid, action: "moved_to_new_database", changes: { from: t.host, to: new URL(url).host, tables: tables.length, rows } });
    return { tables: tables.length, rows, host: new URL(url).host };
  } catch (e) {
    await markTenant(bid, "ready", null, null).catch(() => {}); // back on the old database, as it was
    throw e instanceof AppError ? e : new AppError(`Move failed — the business stays where it was: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await src.end({ timeout: 5 }).catch(() => {});
    await dst.end({ timeout: 5 }).catch(() => {});
  }
}

/** After a successful move: delete the business's old rows from the control database (its directory record stays). */
export async function removeMovedRows(bid: number) {
  const control = await getControlDb();
  const [t] = await control.select().from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, bid));
  if (!t || t.kind !== "cloud" || t.status !== "ready") throw new AppError("Only a business that has finished moving to its own database");
  const src = connect(process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL!);
  try {
    const plan = (await businessTables(src, bid)).filter((p) => p.table !== "businesses");
    await src.begin(async (tx) => {
      await tx.unsafe("set local session_replication_role = replica");
      // children first is not needed with FKs off; the parent filters must still find their rows, so parents go last
      const parentsLast = [...plan.filter((p) => !p.where.startsWith("business_id")), ...plan.filter((p) => p.where.startsWith("business_id"))];
      for (const p of parentsLast) await tx.unsafe(`delete from ${q(p.table)} where ${p.where}`);
    });
  } finally {
    await src.end({ timeout: 5 }).catch(() => {});
  }
}

/**
 * One business's complete data as a file (docs/20 §6) — the desktop backup format (scripts/desktop-boot.ts: a JSON
 * header with tables and columns, then each table's COPY rows), gzipped. So it can also be restored into a desktop app.
 * Read from wherever the business's data is: its own database, or the control database.
 */
export async function exportBusinessStream(bid: number): Promise<ReadableStream<Uint8Array>> {
  const control = await getControlDb();
  const [t] = await control.select().from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, bid));
  if (t?.kind === "offline") throw new AppError("This business keeps its data on its own PCs — back it up from the desktop app");
  const { open } = await import("@/lib/db/secret-box");
  const srcUrl = t?.urlSealed ? await open(t.directUrlSealed ?? t.urlSealed) : (process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL!);
  const src = connect(srcUrl);
  const plan = await businessTables(src, bid);
  // the permission registry travels too, so the file restores into a complete database (roles refer to it)
  plan.push({ table: "permissions", columns: (await src<{ c: string }[]>`select column_name as c from information_schema.columns where table_schema = 'public' and table_name = 'permissions' order by ordinal_position`).map((r) => r.c), where: "true" });
  const [m] = await src<{ n: number }[]>`select count(*)::int as n from drizzle.__drizzle_migrations`;
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      try {
        ctrl.enqueue(enc.encode(JSON.stringify({ format: "billing-backup/1", at: new Date().toISOString(), migrations: m?.n ?? 0, business: bid, tables: plan.map((p) => p.table), columns: Object.fromEntries(plan.map((p) => [p.table, p.columns])) }) + "\n"));
        await src.begin("isolation level repeatable read read only", async (tx) => {
          for (const p of plan) {
            ctrl.enqueue(enc.encode(`\\TABLE ${p.table}\n`));
            const out = await tx.unsafe(`copy (select ${p.columns.map(q).join(", ")} from ${q(p.table)} where ${p.where}) to stdout`).readable();
            for await (const chunk of out) ctrl.enqueue(typeof chunk === "string" ? enc.encode(chunk) : new Uint8Array(chunk));
            ctrl.enqueue(enc.encode("\\.\n"));
          }
        });
        ctrl.close();
      } catch (e) { ctrl.error(e); }
      finally { await src.end({ timeout: 5 }).catch(() => {}); }
    },
  });
  return body.pipeThrough(new CompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
}
