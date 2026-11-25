/**
 * A0 spike, step 4: does a COMMIT reach the storage, or only the operating system's cache?
 *
 * Counts every call Node makes to write and to flush (fsync / fdatasync) while PGlite, with its data in a folder,
 * commits 20 small transactions. Real Postgres flushes its log at every COMMIT; that flush is what makes a bill
 * survive a power cut. A process kill does not test this (the OS cache survives it) — only the flush count does.
 *
 *   node spikes/android-offline/04-durability.mjs [data folder]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

const calls = { writeSync: 0, write: 0, fsyncSync: 0, fdatasyncSync: 0, fsync: 0, fdatasync: 0 };
for (const name of Object.keys(calls)) {
  const real = fs[name];
  fs[name] = function (...args) { calls[name]++; return real.apply(this, args); };
}
syncBuiltinESMExports(); // named imports (`import { writeSync } from "fs"`) see the counters too

const { PGlite } = await import("@electric-sql/pglite");
const dir = process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), "pglite-durability-"));
const run = async (label, options) => {
  const db = await PGlite.create({ dataDir: path.join(dir, label), ...options });
  await db.exec("create table if not exists t (id int generated always as identity primary key, n numeric(18,4))");
  for (const k of Object.keys(calls)) calls[k] = 0;
  for (let i = 0; i < 20; i++) await db.transaction(async (tx) => { await tx.query("insert into t (n) values ($1)", [i]); });
  const during = { ...calls };
  const [fsyncSetting, syncCommit, walSync] = await Promise.all(["fsync", "synchronous_commit", "wal_sync_method"].map(async (s) => (await db.query(`show ${s}`)).rows[0][s]));
  for (const k of Object.keys(calls)) calls[k] = 0;
  await db.close();
  console.log(JSON.stringify({ run: label, commits: 20, writes: during.writeSync + during.write, flushes: during.fsyncSync + during.fdatasyncSync + during.fsync + during.fdatasync,
    flushesAtClose: calls.fsyncSync + calls.fdatasyncSync + calls.fsync + calls.fdatasync, postgres: { fsync: fsyncSetting, synchronous_commit: syncCommit, wal_sync_method: walSync } }));
};
await run("default", {});
await run("strict", { relaxedDurability: false });

// The fix to try: start Postgres WITHOUT "-F" (PGlite's default start-up switch that turns fsync off), make it use
// fsync() for its log (PGlite's fdatasync is an empty stub), and give PGlite's Node file layer the fsync it lacks.
const withFlush = (db) => {
  // the data folder is a mount of Emscripten's NODEFS: its streams carry the real file descriptor as `nfd`
  const mounts = [];
  const walk = (m) => { mounts.push(m); for (const c of m.mounts ?? []) walk(c); };
  walk(db.Module.FS.root.mount);
  const nodefs = mounts.map((m) => m.type).find((t) => t?.stream_ops && "flagsForNode" in t);
  if (!nodefs) throw new Error("PGlite's Node file layer was not found");
  nodefs.stream_ops.fsync = (stream) => { fs.fsyncSync(stream.nfd); return 0; };
};
const params = [...(PGlite.defaultStartParams ?? [])].filter((p) => p !== "-F").concat(["-c", "wal_sync_method=fsync"]);
if (!params.length) console.log("this PGlite has no defaultStartParams to change");
else {
  const label = "flushing";
  const t0 = performance.now();
  const db = await PGlite.create({ dataDir: path.join(dir, label), startParams: params });
  withFlush(db);
  await db.exec("create table if not exists t (id int generated always as identity primary key, n numeric(18,4))");
  for (const k of Object.keys(calls)) calls[k] = 0;
  const t1 = performance.now();
  for (let i = 0; i < 20; i++) await db.transaction(async (tx) => { await tx.query("insert into t (n) values ($1)", [i]); });
  const ms = (performance.now() - t1) / 20;
  const during = { ...calls };
  const shown = {};
  for (const sName of ["fsync", "synchronous_commit", "wal_sync_method"]) shown[sName] = (await db.query(`show ${sName}`)).rows[0][sName];
  await db.close();
  console.log(JSON.stringify({ run: label, commits: 20, writes: during.writeSync + during.write, flushes: during.fsyncSync + during.fdatasyncSync + during.fsync + during.fdatasync, msPerCommit: Math.round(ms * 10) / 10, openMs: Math.round(t1 - t0), postgres: shown }));
}
console.log(`data folder: ${dir}`);
