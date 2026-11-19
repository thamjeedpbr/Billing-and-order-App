/**
 * The tablet's database on this computer, for running the app's tests against it — the same openDatabase() and
 * PgBridge the tablet uses, on a TCP port instead of the app's private socket.
 *
 *   pnpm tablet:db [--port 55470]
 *
 * A PGlite is ONE database, and some suites (tests/sync-*.test.ts) need several — the website's and each device's —
 * which they make with `create database`. So every database NAME in a connection's start-up message gets its own
 * PGlite and bridge here; `drop database <name>` seen on any connection throws that one away. Data lives in a temp
 * folder that is removed on exit. Then:
 *   DATABASE_URL=$U DATABASE_DIRECT_URL=$U pnpm db:migrate && … pnpm db:seed      ($U = postgres://postgres:postgres@127.0.0.1:55470/postgres)
 *   TEST_DATABASE_URL=$U pnpm exec vitest run --no-file-parallelism
 */
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { openDatabase } from "./database";
import { PgBridge } from "./bridge";

const i = process.argv.indexOf("--port");
const port = Number(i > 0 ? process.argv[i + 1] : 55470);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "tablet-dev-db-"));

type Instance = { db: PGlite; bridge: PgBridge; dir: string; sockets: Set<net.Socket> };
const instances = new Map<string, Promise<Instance>>();
let serial = 0;

function instance(name: string): Promise<Instance> {
  let it = instances.get(name);
  if (!it) {
    it = (async () => {
      const dir = path.join(root, `${++serial}-${name.replace(/\W/g, "_")}`);
      const db = await openDatabase(dir);
      const bridge = new PgBridge(db, { port: 0, log: (l) => console.log(`[${name}] ${l}`) });
      await bridge.listen();
      return { db, bridge, dir, sockets: new Set<net.Socket>() };
    })();
    instances.set(name, it);
    it.catch(() => instances.delete(name)); // a failed start is not remembered
  }
  return it;
}

async function dispose(name: string) {
  const pending = instances.get(name);
  if (!pending) return;
  instances.delete(name);
  const it = await pending.catch(() => null);
  if (!it) return;
  for (const s of it.sockets) s.destroy();
  await it.bridge.close().catch(() => {});
  await it.db.close().catch(() => {});
  fs.rmSync(it.dir, { recursive: true, force: true });
}

/** `database` (else `user`) from a v3 start-up message: int32 length, int32 196608, then key\0value\0 pairs. */
function databaseOf(buf: Buffer): string | null {
  if (buf.length < 8 || buf.readInt32BE(4) !== 196608) return null;
  const parts = buf.subarray(8, buf.readInt32BE(0)).toString("utf8").split("\0");
  let user = "postgres";
  for (let k = 0; k + 1 < parts.length; k += 2) {
    if (parts[k] === "database") return parts[k + 1]!;
    if (parts[k] === "user") user = parts[k + 1]!;
  }
  return user;
}

const proxy = net.createServer((client) => {
  client.once("data", async (first) => {
    client.pause();
    const name = databaseOf(first);
    if (!name) { client.destroy(); return; }
    let it: Instance;
    try { it = await instance(name); } catch (e) { console.error(`could not start "${name}":`, e); client.destroy(); return; }
    const upstream = net.connect(it.bridge.port, "127.0.0.1", () => {
      upstream.write(first);
      client.pipe(upstream);
      upstream.pipe(client);
      client.resume();
    });
    it.sockets.add(client);
    client.on("data", (chunk) => {
      const m = /drop database (?:if exists )?"?(\w+)"?/i.exec(chunk.toString("latin1"));
      if (m && m[1] !== name) void dispose(m[1]!);
    });
    const end = () => { it.sockets.delete(client); client.destroy(); upstream.destroy(); };
    client.on("close", end); client.on("error", end);
    upstream.on("close", end); upstream.on("error", end);
  });
});

proxy.listen(port, "127.0.0.1", () => console.log(JSON.stringify({ ready: true, port, data: root })));
const stop = async () => {
  proxy.close();
  for (const n of [...instances.keys()]) await dispose(n);
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
