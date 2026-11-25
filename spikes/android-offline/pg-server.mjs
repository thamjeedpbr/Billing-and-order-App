/**
 * A0 spike: the tablet's database. PGlite (Postgres compiled to WebAssembly) behind a real Postgres socket on
 * 127.0.0.1, so the app's own driver (postgres.js) and code connect to it unchanged — as they do to the PC's
 * embedded Postgres (desktop/src/postgres.ts).
 *
 *   node pg-server.mjs [--port 55440] [--data ./data/pg | memory] [--max 1]
 *
 * Prints one JSON line when ready: { ready, port, startMs, rssMb }.
 */
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const port = Number(arg("port", "55440"));
const data = arg("data", "memory");
const max = Number(arg("max", "1"));

const t0 = performance.now();
const db = await PGlite.create({ dataDir: data === "memory" ? undefined : data, extensions: { pg_trgm } });
const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: max });
await server.start();
console.log(JSON.stringify({ ready: true, port, data, max, startMs: Math.round(performance.now() - t0), rssMb: Math.round(process.memoryUsage().rss / 1048576) }));

const stop = async () => { await server.stop(); await db.close(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
