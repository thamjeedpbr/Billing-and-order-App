// A0 trial: the tablet's whole back end in ONE Node process — database and app server started together, and the
// schema step skipped when the database is already at this build's version. Compare with three processes in turn.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
const t0 = performance.now();
const root = process.cwd();
const require = createRequire(path.join(root, "pglite/x.js"));
const { PGlite } = await import(path.join(root, "pglite/node_modules/@electric-sql/pglite/dist/index.js"));
const { pg_trgm } = await import(path.join(root, "pglite/node_modules/@electric-sql/pglite/dist/contrib/pg_trgm.js"));
const { PGLiteSocketServer } = await import(path.join(root, "pglite/node_modules/@electric-sql/pglite-socket/dist/index.js"));
const DBPORT = 55443, PORT = 3318;
const url = `postgres://postgres:postgres@127.0.0.1:${DBPORT}/postgres`;

// the app server starts at once: it only needs the database when the first request arrives
Object.assign(process.env, { NODE_ENV: "production", APP_RUNTIME: "desktop", PORT: String(PORT), HOSTNAME: "127.0.0.1", DATABASE_URL: url,
  APP_SECRET: process.env.SPIKE_SECRET, JOB_RUNNER_SECRET: process.env.SPIKE_SECRET, DESKTOP_DATA_DIR: path.join(root, "home"), NEXT_TELEMETRY_DISABLED: "1" });
const serverUp = (async () => { createRequire(path.join(root, "server/app/server.js"))("./server.js"); return performance.now(); })();

const db = await PGlite.create({ dataDir: path.join(root, "data/pg"), extensions: { pg_trgm } });
const tDb = performance.now();
const mine = JSON.parse(readFileSync(path.join(root, "server/drizzle/meta/_journal.json"), "utf8")).entries.length;
let theirs = 0;
try { theirs = (await db.query("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0].n; } catch { /* empty database */ }
const tCheck = performance.now();
await new PGLiteSocketServer({ db, port: DBPORT, host: "127.0.0.1", maxConnections: 8 }).start();
const tSock = performance.now();
await serverUp;
let health = "";
for (let i = 0; i < 1200; i++) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/api/health`); if (r.ok) { health = await r.text(); break; } } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 20));
}
const tUp = performance.now();
const page = await fetch(`http://127.0.0.1:${PORT}/setup`); await page.text();
const tPage = performance.now();
const r = (a, b) => Math.round(b - a);
console.log(JSON.stringify({ schema: theirs === mine ? `current (${mine}) — step skipped` : `NEEDS UPDATE ${theirs}/${mine}`, dbOpenMs: r(t0, tDb), versionCheckMs: r(tDb, tCheck), socketMs: r(tCheck, tSock),
  serverAnsweringMs: r(t0, tUp), firstPageMs: r(tUp, tPage), totalMs: r(t0, tPage), rssMb: Math.round(process.memoryUsage().rss / 1048576), health: health.slice(0, 40) }));
if (process.env.SPIKE_EXIT === "clean") { await db.close(); process.exit(0); }
if (process.env.SPIKE_EXIT === "kill") process.kill(process.pid, "SIGKILL");
