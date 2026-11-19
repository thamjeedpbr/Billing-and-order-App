/**
 * The tablet's database (docs/24 §3): PGlite — PostgreSQL compiled to WebAssembly — with its data in one folder of
 * the app's private storage. A shop PC runs a real PostgreSQL (desktop/src/postgres.ts); a tablet can't, so this is
 * the same database engine in a form Node can load.
 *
 * As shipped, PGlite never flushes to storage: it starts Postgres with `-F` (fsync off), its fdatasync is an empty
 * stub and its Node file layer has no fsync at all (measured: 20 commits, 0 flushes — docs/24 §3.3c). A bill would
 * then live only in the tablet's memory cache until Android wrote it out, and a power cut could lose it or damage the
 * database. So openDatabase():
 *   - starts Postgres WITHOUT `-F` and with wal_sync_method=fsync (the one sync call PGlite's glue passes on),
 *   - gives the file layer a real fsync,
 *   - and proves it: a COMMIT must flush, or it refuses to open ("would not survive a power cut").
 */
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

/** How many real flushes this process has made — the proof in openDatabase(), and a number for the health page. */
let flushes = 0;
export const flushCount = () => flushes;

type EmFs = {
  root: { mount: EmMount };
  ErrnoError: new (errno: number) => Error;
};
type EmMount = { type?: { stream_ops?: Record<string, unknown>; realPath?: (node: unknown) => string; flagsForNode?: unknown }; mounts?: EmMount[] };
type EmStream = { nfd?: number; node: unknown };
const EIO = 29; // Emscripten's errno for an I/O error

/** Give PGlite's Node file layer (Emscripten NODEFS) the fsync it lacks. Files carry their real descriptor as `nfd`. */
function installFlush(db: PGlite) {
  const FS = (db as unknown as { Module: { FS: EmFs } }).Module.FS;
  const mounts: EmMount[] = [];
  const walk = (m: EmMount) => { mounts.push(m); for (const c of m.mounts ?? []) walk(c); };
  walk(FS.root.mount);
  const nodefs = mounts.map((m) => m.type).find((t) => t?.stream_ops && "flagsForNode" in t);
  if (!nodefs?.stream_ops) throw new Error("the database's file layer was not found — this PGlite version needs a new flush hook");
  nodefs.stream_ops.fsync = (stream: EmStream) => {
    try {
      if (stream.nfd != null) fs.fsyncSync(stream.nfd);
      else if (nodefs.realPath) syncDir(nodefs.realPath(stream.node)); // a folder: Postgres flushes it after a rename
      flushes++;
      return 0;
    } catch {
      throw new FS.ErrnoError(EIO); // Postgres treats a failed flush as fatal — it must not carry on as if it worked
    }
  };
}

function syncDir(dir: string) {
  let fd: number | undefined;
  try { fd = fs.openSync(dir, "r"); fs.fsyncSync(fd); } catch { /* not every file system lets a folder be flushed */ } finally { if (fd != null) fs.closeSync(fd); }
}

/** Flush every file and folder under `dir`: what a brand-new database wrote before the flush hook was in place. */
function syncTree(dir: string) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) syncTree(p);
    else if (e.isFile()) { const fd = fs.openSync(p, "r"); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
  }
  syncDir(dir);
}

const isEmpty = (dir: string) => !fs.existsSync(dir) || fs.readdirSync(dir).length === 0;

export async function openDatabase(dataDir: string): Promise<PGlite> {
  const fresh = isEmpty(dataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  const startParams = PGlite.defaultStartParams.filter((p) => p !== "-F").concat(["-c", "wal_sync_method=fsync"]);
  const db = await PGlite.create({ dataDir, extensions: { pg_trgm }, startParams });
  try {
    installFlush(db);
    if (fresh) { await db.exec("checkpoint"); syncTree(dataDir); }
    // the proof: Postgres must believe it flushes, and one COMMIT must really reach fsync
    const setting = (await db.query<{ fsync: string }>("show fsync")).rows[0]?.fsync;
    const before = flushes;
    // a transaction that writes to the log but leaves nothing behind (no table of ours in the shop's database)
    await db.exec("begin; select pg_logical_emit_message(true, 'tablet', 'flush probe'); commit;");
    if (setting !== "on" || flushes === before) throw new Error(`the database would not survive a power cut (fsync ${setting}, ${flushes - before} flushes for a commit) — refusing to open it`);
  } catch (e) {
    await db.close().catch(() => {});
    throw e;
  }
  return db;
}

/** How many migrations the database has had applied (0 = empty). The host compares this with the build's own count. */
export async function appliedMigrations(db: PGlite): Promise<number> {
  const t = await db.query<{ ok: boolean }>("select to_regclass('drizzle.__drizzle_migrations') is not null as ok");
  if (!t.rows[0]?.ok) return 0;
  return (await db.query<{ n: number }>("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0]?.n ?? 0;
}
