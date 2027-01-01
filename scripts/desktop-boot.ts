/**
 * Desktop app database tool (docs/18 §B2), bundled by scripts/build-desktop.mjs into desktop/server/boot.cjs and run
 * by Electron with its own Node:
 *   boot.cjs                 bring the local database up to the current schema — Drizzle migrations, the custom SQL
 *                            (functions, stock ledger guards, RLS) and the permission registry. Idempotent.
 *   boot.cjs backup <file>   a consistent snapshot of every table (one read-only REPEATABLE READ transaction, COPY),
 *                            gzipped. The bundled PostgreSQL has no pg_dump, so this is the backup format.
 *   boot.cjs createdb <name> make a company's own database in this PC's PostgreSQL if it isn't there (docs/39;
 *                            DATABASE_URL is the server's "postgres" database). Only co_c<digits>.
 *   boot.cjs restore <file>  replace all data with a backup's (schema first brought up to date; triggers and foreign
 *                            keys held off while loading; identity sequences moved past the restored ids).
 *   boot.cjs unlock <file> <to>  open a backup locked with a passphrase (env BACKUP_PASSPHRASE; exit 5 = wrong one).
 * Env: DATABASE_URL (the local Postgres), DESKTOP_MIGRATIONS_DIR (the bundled drizzle/ folder), DESKTOP_NODE (this
 * PC's sync node — its licence series, docs/18 §B3a).
 */
import { createReadStream, createWriteStream, readdirSync, readFileSync, renameSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createGunzip, createGzip } from "node:zlib";
import readline from "node:readline";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import * as schema from "../src/lib/db/schema";
import { seedPermissionRegistry } from "../src/lib/services/provision";
import { bootSchema, connect, migrationsDir } from "./boot-schema";
import { decryptBackup } from "../src/lib/files/backup-format";
import { rebaseLog } from "../src/lib/sync/rebase";

export { bootSchema };
const FORMAT = "billing-backup/1";

/**
 * Setup D (docs/24 §2.3): this PC works straight on the business's own database, which every PC of the business and the
 * website share — so nothing here may change it for this PC alone (no sync node, no roles). Only the schema version is
 * compared: same → go; database older → bring it up to date once, under a lock (the website normally has already);
 * database newer → this app is too old. Exit codes for the shell: 3 = update this app, 4 = the database needs updating
 * and this login may not do it.
 */
export async function bootDirect(url: string, dir = migrationsDir()) {
  const tls = /[?&]sslmode=/.test(url) || /@(localhost|127\.0\.0\.1)[:/]/.test(url) ? {} : { ssl: "require" as const };
  const client = postgres(url, { prepare: false, max: 1, onnotice: () => {}, connect_timeout: 20, ...tls });
  try {
    const mine = (JSON.parse(readFileSync(path.join(dir, "meta", "_journal.json"), "utf8")) as { entries: unknown[] }).entries.length;
    const count = async () => {
      const [t] = await client<{ ok: boolean }[]>`select to_regclass('drizzle.__drizzle_migrations') is not null as ok`;
      return t?.ok ? Number((await client<{ n: number }[]>`select count(*)::int as n from drizzle.__drizzle_migrations`)[0]?.n ?? 0) : 0;
    };
    const theirs = await count();
    if (theirs > mine) { console.error(`desktop-boot direct: the database is at version ${theirs}, this app knows ${mine}`); process.exitCode = 3; return; }
    if (theirs === mine) return;
    await client`select pg_advisory_lock(7344, 1)`; // two PCs starting together migrate once
    try {
      if ((await count()) >= mine) return;
      const db = drizzle(client, { schema, casing: "snake_case" });
      await migrate(db, { migrationsFolder: dir });
      for (const f of readdirSync(path.join(dir, "custom")).filter((f) => f.endsWith(".sql")).sort()) await client.unsafe(readFileSync(path.join(dir, "custom", f), "utf8"));
      await seedPermissionRegistry(db as never);
    } catch (e) {
      console.error("desktop-boot direct: could not update the database:", e);
      process.exitCode = 4;
    } finally {
      await client`select pg_advisory_unlock(7344, 1)`.catch(() => {});
    }
  } finally {
    await client.end({ timeout: 5 });
  }
}

const tablesOf = async (sql: postgres.Sql | postgres.TransactionSql) =>
  (await sql<{ t: string }[]>`select table_name as t from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`).map((r) => r.t);
/** Each table's columns in order — the backup records them so a later version (with added / dropped columns) can load it. */
const columnsOf = async (sql: postgres.Sql | postgres.TransactionSql) => {
  const rows = await sql<{ t: string; c: string }[]>`select table_name as t, column_name as c from information_schema.columns where table_schema = 'public' order by table_name, ordinal_position`;
  const out: Record<string, string[]> = {};
  for (const r of rows) (out[r.t] ??= []).push(r.c);
  return out;
};
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Line format: a JSON header, then per table `\TABLE <name>`, its COPY text rows, and `\.` — rows can't be `\.` (COPY escapes backslashes). */
export async function backup(url: string, file: string) {
  const sql = connect(url);
  const gz = createGzip();
  // written under a temporary name and renamed when complete: a failed backup never looks like a good one
  const part = `${file}.part`;
  const out = gz.pipe(createWriteStream(part));
  const write = (s: string) => new Promise<void>((res) => (gz.write(s) ? res() : gz.once("drain", () => res())));
  await sql.begin("isolation level repeatable read read only", async (tx) => {
    const tables = await tablesOf(tx);
    const columns = await columnsOf(tx);
    const [m] = await tx<{ n: number }[]>`select count(*)::int as n from drizzle.__drizzle_migrations`;
    await write(JSON.stringify({ format: FORMAT, at: new Date().toISOString(), migrations: m?.n ?? 0, tables, columns }) + "\n");
    // progress for the app's "Backing up…" screen: rows copied against Postgres's row estimate, as `progress <pct>`
    // lines on stdout (desktop/src/backup.ts). An estimate only — never shows 100 before the file is complete.
    const est = await tx<{ t: string; n: number }[]>`select c.relname as t, greatest(c.reltuples, 0)::float8 as n from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')`;
    const rowsOf = new Map(est.map((r) => [r.t, Number(r.n)]));
    const total = Math.max(1, tables.reduce((a, t) => a + (rowsOf.get(t) ?? 0) + 1, 0));
    let done = 0, shown = -1;
    const tick = () => { const pct = Math.min(99, Math.floor((done / total) * 100)); if (pct !== shown) { shown = pct; console.log(`progress ${pct}`); } };
    tick();
    for (const t of tables) {
      await write(`\\TABLE ${t}\n`);
      const stream = await tx.unsafe(`copy ${q(t)} (${(columns[t] ?? []).map(q).join(", ")}) to stdout`).readable();
      const cap = done + (rowsOf.get(t) ?? 0); // a table bigger than its estimate doesn't push past its share
      for await (const chunk of stream) {
        const text = chunk.toString();
        await write(text);
        let n = 0; for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n++;
        done = Math.min(cap, done + n); tick();
      }
      done = cap + 1; tick();
      await write("\\.\n");
    }
  });
  await sql.end();
  await new Promise<void>((res, rej) => { out.on("finish", () => res()); out.on("error", rej); gz.end(); });
  renameSync(part, file);
}

export async function restore(url: string, file: string, dir = migrationsDir()) {
  await bootSchema(url, dir); // the backup may be older than this version: load it into the current schema
  const sql = connect(url);
  const lines = readline.createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
  const it = lines[Symbol.asyncIterator]();
  const first = await it.next();
  const head = JSON.parse(String(first.value ?? "{}")) as { format?: string; tables?: string[]; columns?: Record<string, string[]> };
  if (head.format !== FORMAT) throw new Error("not a billing backup");
  await sql.begin(async (tx) => {
    await tx.unsafe("set local session_replication_role = replica"); // no FK checks / ledger guards while loading
    const tables = await tablesOf(tx);
    const current = await columnsOf(tx);
    // ZATCA (docs/36): each device's counter and hash chain only move forward — ZATCA already has every bill signed
    // after this backup was made. Their heads are kept and put back over the backup's older ones below.
    const heads = tables.includes("zatca_units")
      ? await tx<{ id: string; serial: string; icv: string; hash: string | null }[]>`select id::text, serial_number as serial, icv::text, last_hash as hash from zatca_units`
      : [];
    await tx.unsafe(`truncate ${tables.map((t) => `"${t}"`).join(", ")} restart identity cascade`);
    // keep: positions of the backup's fields that still exist (null = all of them, in order)
    let cur: { t: string; w: import("node:stream").Writable; done: Promise<void>; keep: number[] | null } | null = null;
    for (let r = await it.next(); !r.done; r = await it.next()) {
      const line = r.value;
      if (!cur) {
        const m = /^\\TABLE (\w+)$/.exec(line);
        if (!m) continue;
        if (!tables.includes(m[1]!)) { cur = { t: m[1]!, w: null as never, done: Promise.resolve(), keep: null }; continue; } // a table this version dropped
        // load by column name: columns added since the backup take their defaults, dropped ones are skipped
        const had = head.columns?.[m[1]!] ?? current[m[1]!] ?? [];
        const now = new Set(current[m[1]!] ?? []);
        const keepIdx = had.map((c, i) => (now.has(c) ? i : -1)).filter((i) => i >= 0);
        const cols = keepIdx.map((i) => had[i]!);
        const w = await tx.unsafe(`copy ${q(m[1]!)} (${cols.map(q).join(", ")}) from stdin`).writable();
        cur = { t: m[1]!, w, done: new Promise((res, rej) => { w.on("finish", () => res()); w.on("error", rej); }), keep: keepIdx.length === had.length ? null : keepIdx };
        continue;
      }
      if (line === "\\.") { if (cur.w) { cur.w.end(); await cur.done; } cur = null; continue; }
      // COPY text format: fields split on a real tab (a tab inside a value is escaped as \t)
      const row = cur.keep ? ((f) => cur!.keep!.map((i) => f[i]).join("\t"))(line.split("\t")) : line;
      if (cur.w && !cur.w.write(row + "\n")) await new Promise((res) => cur!.w.once("drain", res));
    }
    for (const h of heads) await tx`update zatca_units set icv = ${h.icv}::bigint, last_hash = ${h.hash} where id = ${h.id}::bigint and serial_number = ${h.serial} and icv < ${h.icv}::bigint`;
    await rebaseLog(tx); // the change log of another PostgreSQL (a replaced PC): what is made here must still go up
    // identity columns continue after the highest restored id
    const ids = await tx<{ t: string; c: string }[]>`select table_name as t, column_name as c from information_schema.columns where table_schema = 'public' and is_identity = 'YES'`;
    for (const { t, c } of ids) await tx.unsafe(`select setval(pg_get_serial_sequence('"${t}"', '${c}'), coalesce((select max("${c}") from "${t}"), 0) + 1, false)`);
  });
  await sql.end();
}

/** docs/39: a company's own database (co_c<digits>) beside the first company's "postgres". Idempotent. */
export async function createCompanyDb(url: string, name: string) {
  if (!/^co_c[0-9]{1,6}$/.test(name)) throw new Error(`not a company database name: ${name}`);
  const sql = postgres(url, { max: 1, onnotice: () => {}, connect_timeout: 20 });
  try {
    const [has] = await sql<{ ok: boolean }[]>`select exists(select 1 from pg_database where datname = ${name}) as ok`;
    if (!has?.ok) await sql.unsafe(`create database "${name}" template template0 encoding 'UTF8' lc_collate 'C' lc_ctype 'C'`);
  } finally { await sql.end({ timeout: 5 }); }
}

/** docs/38 §14: open a backup locked with a passphrase (backup-format.ts) into a plain .backup.gz beside it. */
export async function unlock(file: string, to: string, passphrase: string) {
  const plain = await decryptBackup(new Uint8Array(await readFile(file)), passphrase);
  await writeFile(to, plain, { mode: 0o600 });
}

if (typeof require !== "undefined" && require.main === module) {
  const [cmd, file, to] = process.argv.slice(2);
  const url = process.env.DATABASE_URL!;
  const job = cmd === "backup" && file ? backup(url, file) : cmd === "unlock" && file && to ? unlock(file, to, process.env.BACKUP_PASSPHRASE ?? "")
    : cmd === "restore" && file ? restore(url, file) : cmd === "direct" ? bootDirect(url)
    : cmd === "createdb" && file ? createCompanyDb(url, file) : bootSchema(url);
  job.then(() => { console.log(`desktop-boot: ${cmd ?? "schema"} done`); }).catch((e) => { console.error(`desktop-boot ${cmd ?? "schema"} failed:`, e); process.exit(cmd === "unlock" && /Wrong passphrase/.test(String(e)) ? 5 : 1); });
}
