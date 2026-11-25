// pnpm build:android — the tablet's back end (docs/24 §3), packed for the Android app's "offline" build:
//   android/offline/payload/
//     app/                 the Next.js standalone server — the SAME build a shop PC runs (pnpm build:desktop), without
//                          `sharp` (no Android build of it exists; the app optimises no images)
//     drizzle/             migrations + custom SQL, applied in-process by the host
//     host.cjs             tablet/host.ts bundled: database + bridge + schema step + server start, one Node process
//     node_modules/@electric-sql/pglite   the database engine (WebAssembly), as files: it can't be bundled
//   android/app/src/offline/assets/payload.zip + payload.version   what the APK carries and unpacks on first start
//   android/offline/jniLibs/arm64-v8a/libnode.so      Node for Android, when --node is given (kept between runs)
// Flags: --reuse-server  use desktop/server as it is instead of rebuilding it (it must be from this same commit).
//        --node <folder> a Node built for Android arm64: <folder>/node, and <folder>/lib/*.so if that build needs
//                        loose libraries (Termux's does; our own release build must not — docs/24 §3.3b).
// Like the desktop build, the output is scanned for every secret in .env / .env.local and the build fails on a hit.
import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parse } from "dotenv";

const root = process.cwd();
const server = path.join(root, "desktop", "server");
const out = path.join(root, "android", "offline");
const payload = path.join(out, "payload");
const assets = path.join(root, "android", "app", "src", "offline", "assets");
const SECRET_KEYS = ["DATABASE_URL", "DATABASE_DIRECT_URL", "SUPABASE_SERVICE_ROLE_KEY", "JOB_RUNNER_SECRET", "APP_SECRET", "TEST_DATABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_URL"];

if (!process.argv.includes("--reuse-server") || !existsSync(path.join(server, "app", "server.js"))) {
  console.log("▸ app server (pnpm build:desktop)");
  execSync("node scripts/build-desktop.mjs", { stdio: "inherit" });
}

rmSync(payload, { recursive: true, force: true });
mkdirSync(payload, { recursive: true });

const nodeAt = process.argv.indexOf("--node");
if (nodeAt > 0) {
  const from = path.resolve(process.argv[nodeAt + 1] ?? "");
  const bin = [path.join(from, "node"), path.join(from, "libnode.so")].find((f) => existsSync(f));
  if (!bin) { console.error(`--node: no node binary in ${from}`); process.exit(1); }
  const magic = readFileSync(bin).subarray(0, 20);
  // ELF, 64-bit, machine 183 = AArch64
  if (magic.toString("latin1", 0, 4) !== "\x7fELF" || magic[4] !== 2 || magic.readUInt16LE(18) !== 183) { console.error(`--node: ${bin} is not an arm64 program`); process.exit(1); }
  console.log("▸ Node for Android");
  const jni = path.join(out, "jniLibs", "arm64-v8a");
  rmSync(path.join(out, "jniLibs"), { recursive: true, force: true });
  mkdirSync(jni, { recursive: true });
  cpSync(bin, path.join(jni, "libnode.so"), { dereference: true });
  if (existsSync(path.join(from, "lib"))) {
    cpSync(path.join(from, "lib"), path.join(payload, "lib"), { recursive: true, dereference: true });
    console.log(`  ! ${readdirSync(path.join(payload, "lib")).length} loose libraries go into the payload — fine for a trial, not for a release`);
  }
}

console.log("▸ copy server");
const NO_ANDROID = [path.join("node_modules", "sharp"), path.join("node_modules", "@img")];
cpSync(path.join(server, "app"), path.join(payload, "app"), { recursive: true, filter: (src) => !NO_ANDROID.some((n) => src.endsWith(n)) });
cpSync(path.join(server, "drizzle"), path.join(payload, "drizzle"), { recursive: true });
// the server must have been built with the tablet's database switch in it
const hasSwitch = (dir) => readdirSync(dir, { withFileTypes: true }).some((e) => e.isDirectory() ? hasSwitch(path.join(dir, e.name)) : e.name.endsWith(".js") && readFileSync(path.join(dir, e.name), "latin1").includes("DESKTOP_DB_SOCKET"));
if (!hasSwitch(path.join(payload, "app", ".next", "server"))) { console.error("The server build is older than the tablet support (no DESKTOP_DB_SOCKET in it) — run without --reuse-server."); process.exit(1); }

console.log("▸ host (database + bridge + server, one process)");
execFileSync("pnpm", ["exec", "esbuild", "tablet/host.ts", "--bundle", "--platform=node", "--target=node22", "--format=cjs",
  "--external:@electric-sql/pglite", "--external:@electric-sql/pglite/*", "--alias:server-only=./scripts/stubs/server-only.ts",
  `--outfile=${path.join(payload, "host.cjs")}`, "--log-level=warning"], { stdio: "inherit" });

console.log("▸ database engine");
const pgSrc = path.join(root, "node_modules", "@electric-sql", "pglite");
const pgDst = path.join(payload, "node_modules", "@electric-sql", "pglite");
// everything the engine loads at run time; of the bundled extensions only pg_trgm is used (migration 0000)
const wanted = (rel) => !/\.(map|d\.ts|d\.cts)$/.test(rel) && (!rel.endsWith(".tar.gz") || path.basename(rel) === "pg_trgm.tar.gz");
cpSync(path.join(pgSrc, "dist"), path.join(pgDst, "dist"), { recursive: true, dereference: true, filter: (src) => statSync(src).isDirectory() || wanted(src) });
cpSync(path.join(pgSrc, "package.json"), path.join(pgDst, "package.json"), { dereference: true });
// the host must load from the payload alone, exactly as it will on the tablet
execFileSync(process.execPath, ["-e", "require('@electric-sql/pglite'); require('@electric-sql/pglite/contrib/pg_trgm'); require('./app/node_modules/next/package.json')"], { cwd: payload, stdio: "inherit" });
console.log("  ✓ the database engine and the server load from the payload");

console.log("▸ secret scan");
const secrets = [];
for (const f of [".env", ".env.local"]) {
  if (!existsSync(path.join(root, f))) continue;
  const env = parse(readFileSync(path.join(root, f)));
  for (const k of SECRET_KEYS) if (env[k] && env[k].length >= 12) secrets.push({ k, v: env[k] });
}
let leaks = 0, files = 0, bytes = 0;
const hash = createHash("sha256");
const walk = (dir) => {
  for (const name of readdirSync(dir).sort()) {
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) { walk(p); continue; }
    if (name.startsWith(".env")) { rmSync(p); continue; }
    const data = readFileSync(p);
    files++; bytes += data.length;
    hash.update(path.relative(payload, p)).update(data);
    const text = data.toString("latin1");
    for (const s of secrets) if (text.includes(s.v)) { console.error(`  ✗ ${s.k} found in ${path.relative(root, p)}`); leaks++; }
  }
};
walk(payload);
if (leaks) { console.error(`Secret scan failed: ${leaks} hit(s). Nothing from the hosted app's environment may ship in the tablet app.`); process.exit(1); }
console.log(`  ✓ no secrets (${secrets.length} values checked in ${files} files)`);

console.log("▸ pack");
const version = hash.digest("hex").slice(0, 16);
rmSync(assets, { recursive: true, force: true });
mkdirSync(assets, { recursive: true });
execFileSync("zip", ["-r", "-q", "-6", path.join(assets, "payload.zip"), "."], { cwd: payload, stdio: "inherit" });
writeFileSync(path.join(assets, "payload.version"), version);
const mb = (n) => (n / 1048576).toFixed(1);
console.log(`Done: ${path.relative(root, payload)} — ${files} files, ${mb(bytes)} MB; payload.zip ${mb(statSync(path.join(assets, "payload.zip")).size)} MB, version ${version}`);
