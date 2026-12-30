import postgres from "postgres";
import { migrateDatabase, schemaVersion } from "@/lib/db/migrate";
import { BACKUP_FORMAT, readBackup } from "./backup-format";

/**
 * docs/31 §A5 — the whole main (control) database as one backup file, and putting it back into an empty database.
 * Same file format as a business backup (backup-format.ts) with business 0: every table of `public`, plus the
 * Supabase sign-ins (auth.users, auth.identities), without which nobody could log in to a restored platform.
 * No server-only import: scripts/restore-platform.ts runs this outside Next.
 */

/** Queued work isn't kept: restoring it would send old messages and refunds again. */
const NO_ROWS = new Set(["jobs"]);
const AUTH = ["auth.users", "auth.identities"];

const q = (n: string) => n.split(".").map((p) => `"${p.replace(/"/g, '""')}"`).join(".");

function connect(url: string) {
  let ssl: "require" | undefined;
  if (!/[?&]sslmode=/.test(url)) { try { ssl = ["localhost", "127.0.0.1", "::1"].includes(new URL(url).hostname) ? undefined : "require"; } catch { /* as typed */ } }
  return postgres(url, { prepare: false, max: 1, connect_timeout: 15, onnotice: () => {}, ssl });
}

/** Columns that can be written back (generated ones are worked out by the database). */
async function columnsOf(sql: postgres.Sql | postgres.TransactionSql): Promise<Map<string, string[]>> {
  const rows = await sql<{ s: string; t: string; c: string }[]>`
    select c.table_schema as s, c.table_name as t, c.column_name as c from information_schema.columns c
    join information_schema.tables x on x.table_schema = c.table_schema and x.table_name = c.table_name and x.table_type = 'BASE TABLE'
    where (c.table_schema = 'public' or (c.table_schema = 'auth' and c.table_name in ('users', 'identities'))) and c.is_generated = 'NEVER'
    order by c.table_schema, c.table_name, c.ordinal_position`;
  const out = new Map<string, string[]>();
  for (const r of rows) { const k = r.s === "public" ? r.t : `${r.s}.${r.t}`; out.set(k, [...(out.get(k) ?? []), r.c]); }
  return out;
}

export async function dumpDatabase(url: string): Promise<Uint8Array> {
  const src = connect(url);
  try {
    const enc = new TextEncoder();
    const parts: Uint8Array[] = [];
    // one snapshot: the tables agree with each other
    await src.begin("isolation level repeatable read read only", async (tx) => {
      const cols = await columnsOf(tx);
      const tables = [...cols.keys()];
      const [m] = await tx<{ n: number }[]>`select count(*)::int as n from drizzle.__drizzle_migrations`;
      parts.push(enc.encode(JSON.stringify({ format: BACKUP_FORMAT, at: new Date().toISOString(), migrations: m?.n ?? 0, business: 0, tables, columns: Object.fromEntries(cols) }) + "\n"));
      for (const t of tables) {
        parts.push(enc.encode(`\\TABLE ${t}\n`));
        if (!NO_ROWS.has(t)) {
          const out = await tx.unsafe(`copy (select ${cols.get(t)!.map(q).join(", ")} from ${q(t)}) to stdout`).readable();
          for await (const chunk of out) parts.push(typeof chunk === "string" ? enc.encode(chunk) : new Uint8Array(chunk));
        }
        parts.push(enc.encode("\\.\n"));
      }
    });
    const gz = new Blob(parts as BlobPart[]).stream().pipeThrough(new CompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
    return new Uint8Array(await new Response(gz).arrayBuffer());
  } finally {
    await src.end({ timeout: 5 }).catch(() => {});
  }
}

/** The header line and each table's COPY lines. */
async function sections(gz: Uint8Array): Promise<{ header: { migrations: number; business: number; columns: Record<string, string[]>; tables: string[] }; rows: Map<string, string> }> {
  await readBackup(gz); // throws on a cut-short or damaged file
  const stream = new Blob([gz as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  const lines = (await new Response(stream).text()).split("\n");
  const header = JSON.parse(lines[0]!);
  const rows = new Map<string, string>();
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]!.startsWith("\\TABLE ")) continue;
    const t = lines[i]!.slice(7);
    const from = ++i;
    while (lines[i] !== "\\.") i++;
    rows.set(t, i > from ? lines.slice(from, i).join("\n") + "\n" : "");
  }
  return { header, rows };
}

/**
 * Put a platform backup into an EMPTY database (a new Supabase project, or a plain PostgreSQL). Everything happens in
 * one transaction after the tables are made, and each table's rows are counted against the file.
 */
export async function restoreDatabase(gz: Uint8Array, url: string): Promise<{ tables: number; rows: number; skipped: string[] }> {
  const { header, rows } = await sections(gz);
  if (header.business !== 0) throw new Error("This is a business's backup, not the platform's");
  const dst = connect(url);
  try {
    const [used] = await dst<{ n: number }[]>`select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`;
    if (used!.n) throw new Error("The database isn't empty — restore into a new one");
    await migrateDatabase(dst);
    const version = await schemaVersion(dst);
    if (header.migrations > version) throw new Error("The backup is from a newer version of the app — update the code first");
    let total = 0;
    const skipped: string[] = [];
    await dst.begin(async (tx) => {
      await tx.unsafe("set local session_replication_role = replica"); // FKs / ledger guards off while loading
      await tx.unsafe("select set_config('app.sync_apply', 'on', true)");
      const have = await columnsOf(tx);
      // the migrations seed some rows (countries, permissions…): the backup's own replace them
      const own = header.tables.filter((t) => have.has(t) && !AUTH.includes(t));
      await tx.unsafe(`truncate ${own.map(q).join(", ")} cascade`);
      for (const t of header.tables) {
        const data = rows.get(t) ?? "";
        const n = data ? data.split("\n").length - 1 : 0;
        const cols = have.get(t);
        if (!cols) {
          if (AUTH.includes(t)) { skipped.push(t); continue; } // a plain PostgreSQL has no sign-in tables
          throw new Error(`Table "${t}" is missing in this version of the app`);
        }
        if (AUTH.includes(t)) {
          const [x] = await tx.unsafe<{ n: number }[]>(`select count(*)::int as n from ${q(t)}`) as unknown as [{ n: number }];
          if (x.n) throw new Error(`${t} already has sign-ins — restore into a new project`);
        }
        const names = header.columns[t]!;
        const gone = names.filter((c) => !cols.includes(c));
        if (gone.length) throw new Error(`${t} no longer has the column ${gone[0]} — restore with the release that made the backup`);
        if (n) {
          const into = await tx.unsafe(`copy ${q(t)} (${names.map(q).join(", ")}) from stdin`).writable();
          await new Promise<void>((resolve, reject) => { into.on("error", reject); into.on("finish", () => resolve()); into.end(data); });
        }
        const [c] = await tx.unsafe<{ n: number }[]>(`select count(*)::int as n from ${q(t)}`) as unknown as [{ n: number }];
        if (c.n !== n) throw new Error(`Restore check failed for ${t}: ${n} rows in the backup, ${c.n} restored`);
        total += n;
      }
      const ids = await tx<{ t: string; c: string }[]>`select table_name as t, column_name as c from information_schema.columns where table_schema = 'public' and is_identity = 'YES'`;
      for (const { t, c } of ids) await tx.unsafe(`select setval(pg_get_serial_sequence('${q(t)}', '${c}'), coalesce((select max(${q(c)}) from ${q(t)}), 0) + 1, false)`);
    });
    return { tables: header.tables.length - skipped.length, rows: total, skipped };
  } finally {
    await dst.end({ timeout: 5 }).catch(() => {});
  }
}
