/**
 * Desktop app database tool (docs/18 §B2), bundled by scripts/build-desktop.mjs into desktop/server/boot.cjs and run
 * by Electron with its own Node:
 *   boot.cjs                 bring the local database up to the current schema — Drizzle migrations, the custom SQL
 *                            (functions, stock ledger guards, RLS) and the permission registry. Idempotent.
 *   boot.cjs backup <file>   a consistent snapshot of every table (one read-only REPEATABLE READ transaction, COPY),
 *                            gzipped. The bundled PostgreSQL has no pg_dump, so this is the backup format.
 *   boot.cjs restore <file>  replace all data with a backup's (schema first brought up to date; triggers and foreign
 *                            keys held off while loading; identity sequences moved past the restored ids).
 * Env: DATABASE_URL (the local Postgres), DESKTOP_MIGRATIONS_DIR (the bundled drizzle/ folder).
 */
import { createReadStream, createWriteStream, readFileSync } from "node:fs";
import path from "node:path";
import { createGunzip, createGzip } from "node:zlib";
import readline from "node:readline";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import * as schema from "../src/lib/db/schema";
import { seedPermissionRegistry } from "../src/lib/services/provision";

const FORMAT = "billing-backup/1";
const connect = (url: string) => postgres(url, { prepare: false, max: 1, onnotice: () => {} });
const migrationsDir = () => process.env.DESKTOP_MIGRATIONS_DIR ?? path.join(process.cwd(), "drizzle");

export async function bootSchema(url: string, dir = migrationsDir()) {
  const client = connect(url);
  const db = drizzle(client, { schema, casing: "snake_case" });
  // the RLS files grant to Supabase's role; locally it just has to exist
  await client.unsafe(`do $$ begin if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if; end $$`);
  await migrate(db, { migrationsFolder: dir });
  for (const f of ["0001_functions_and_rls.sql", "0002_stock.sql", "0003_lockdown.sql"]) await client.unsafe(readFileSync(path.join(dir, "custom", f), "utf8"));
  await seedPermissionRegistry(db as never);
  await client.end();
}

const tablesOf = async (sql: postgres.Sql | postgres.TransactionSql) =>
  (await sql<{ t: string }[]>`select table_name as t from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`).map((r) => r.t);

/** Line format: a JSON header, then per table `\TABLE <name>`, its COPY text rows, and `\.` — rows can't be `\.` (COPY escapes backslashes). */
export async function backup(url: string, file: string) {
  const sql = connect(url);
  const gz = createGzip();
  const out = gz.pipe(createWriteStream(file));
  const write = (s: string) => new Promise<void>((res) => (gz.write(s) ? res() : gz.once("drain", () => res())));
  await sql.begin("isolation level repeatable read read only", async (tx) => {
    const tables = await tablesOf(tx);
    const [m] = await tx<{ n: number }[]>`select count(*)::int as n from drizzle.__drizzle_migrations`;
    await write(JSON.stringify({ format: FORMAT, at: new Date().toISOString(), migrations: m?.n ?? 0, tables }) + "\n");
    for (const t of tables) {
      await write(`\\TABLE ${t}\n`);
      const stream = await tx.unsafe(`copy "${t}" to stdout`).readable();
      for await (const chunk of stream) await write(chunk.toString());
      await write("\\.\n");
    }
  });
  await sql.end();
  await new Promise<void>((res, rej) => { out.on("finish", () => res()); out.on("error", rej); gz.end(); });
}

export async function restore(url: string, file: string, dir = migrationsDir()) {
  await bootSchema(url, dir); // the backup may be older than this version: load it into the current schema
  const sql = connect(url);
  const lines = readline.createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
  const it = lines[Symbol.asyncIterator]();
  const first = await it.next();
  const head = JSON.parse(String(first.value ?? "{}")) as { format?: string; tables?: string[] };
  if (head.format !== FORMAT) throw new Error("not a billing backup");
  await sql.begin(async (tx) => {
    await tx.unsafe("set local session_replication_role = replica"); // no FK checks / ledger guards while loading
    const tables = await tablesOf(tx);
    await tx.unsafe(`truncate ${tables.map((t) => `"${t}"`).join(", ")} restart identity cascade`);
    let cur: { t: string; w: import("node:stream").Writable; done: Promise<void> } | null = null;
    for (let r = await it.next(); !r.done; r = await it.next()) {
      const line = r.value;
      if (!cur) {
        const m = /^\\TABLE (\w+)$/.exec(line);
        if (!m) continue;
        if (!tables.includes(m[1]!)) { cur = { t: m[1]!, w: null as never, done: Promise.resolve() }; continue; } // a table this version dropped
        const w = await tx.unsafe(`copy "${m[1]}" from stdin`).writable();
        cur = { t: m[1]!, w, done: new Promise((res, rej) => { w.on("finish", () => res()); w.on("error", rej); }) };
        continue;
      }
      if (line === "\\.") { if (cur.w) { cur.w.end(); await cur.done; } cur = null; continue; }
      if (cur.w && !cur.w.write(line + "\n")) await new Promise((res) => cur!.w.once("drain", res));
    }
    // identity columns continue after the highest restored id
    const ids = await tx<{ t: string; c: string }[]>`select table_name as t, column_name as c from information_schema.columns where table_schema = 'public' and is_identity = 'YES'`;
    for (const { t, c } of ids) await tx.unsafe(`select setval(pg_get_serial_sequence('"${t}"', '${c}'), coalesce((select max("${c}") from "${t}"), 0) + 1, false)`);
  });
  await sql.end();
}

if (typeof require !== "undefined" && require.main === module) {
  const [cmd, file] = process.argv.slice(2);
  const url = process.env.DATABASE_URL!;
  const job = cmd === "backup" && file ? backup(url, file) : cmd === "restore" && file ? restore(url, file) : bootSchema(url);
  job.then(() => { console.log(`desktop-boot: ${cmd ?? "schema"} done`); }).catch((e) => { console.error(`desktop-boot ${cmd ?? "schema"} failed:`, e); process.exit(1); });
}
