/**
 * A0 spike, test harness only: several PGlite databases behind one Postgres address.
 *
 * A PGlite instance is ONE database. The sync tests (tests/sync-*.test.ts) need several — the website's and each
 * PC's — and make them with `create database`. This listens on one port and gives every database name in the
 * connection's start-up message its own in-memory PGlite, so those tests run unchanged:
 *   postgres://postgres:postgres@127.0.0.1:55460/<any name>
 * `drop database <name>` seen on any connection throws that instance away.
 *
 *   node pg-multi.mjs [--port 55460]
 *
 * Not for the tablet itself: there one PGlite is the tablet's one database (pg-server.mjs).
 */
import net from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const i = process.argv.indexOf("--port");
const port = Number(i > 0 ? process.argv[i + 1] : 55460);

/** database name → { db, server, port, sockets } (a promise while it starts) */
const instances = new Map();

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function instance(name) {
  let it = instances.get(name);
  if (!it) {
    it = (async () => {
      const db = await PGlite.create({ extensions: { pg_trgm } });
      const p = await freePort();
      const server = new PGLiteSocketServer({ db, port: p, host: "127.0.0.1", maxConnections: 16 });
      await server.start();
      return { db, server, port: p, sockets: new Set() };
    })();
    instances.set(name, it);
  }
  return it;
}

async function dispose(name) {
  const pending = instances.get(name);
  if (!pending) return;
  instances.delete(name);
  const it = await pending;
  for (const s of it.sockets) s.destroy();
  await it.server.stop().catch(() => {});
  await it.db.close().catch(() => {});
}

/** `database` from a v3 start-up message: int32 length, int32 196608, then key\0value\0 pairs. */
function databaseOf(buf) {
  if (buf.length < 8 || buf.readInt32BE(4) !== 196608) return null;
  const parts = buf.subarray(8, buf.readInt32BE(0)).toString("utf8").split("\0");
  let user = "postgres";
  for (let k = 0; k + 1 < parts.length; k += 2) {
    if (parts[k] === "database") return parts[k + 1];
    if (parts[k] === "user") user = parts[k + 1];
  }
  return user;
}

const proxy = net.createServer((client) => {
  client.once("data", async (first) => {
    client.pause();
    const name = databaseOf(first);
    if (!name) { client.destroy(); return; }
    let it;
    try { it = await instance(name); } catch (e) { console.error(`pg-multi: could not start "${name}":`, e); client.destroy(); return; }
    const upstream = net.connect(it.port, "127.0.0.1", () => {
      upstream.write(first);
      client.pipe(upstream);
      upstream.pipe(client);
      client.resume();
    });
    it.sockets.add(client);
    // a database dropped by the tests is thrown away here too
    client.on("data", (chunk) => {
      const m = /drop database (?:if exists )?"?(\w+)"?/i.exec(chunk.toString("latin1"));
      if (m && m[1] !== name) void dispose(m[1]);
    });
    const end = () => { it.sockets.delete(client); client.destroy(); upstream.destroy(); };
    client.on("close", end); client.on("error", end);
    upstream.on("close", end); upstream.on("error", end);
  });
});

proxy.listen(port, "127.0.0.1", () => console.log(JSON.stringify({ ready: true, port })));
const stop = async () => { for (const n of [...instances.keys()]) await dispose(n); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
