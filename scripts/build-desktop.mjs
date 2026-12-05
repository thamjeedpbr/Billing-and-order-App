// pnpm build:desktop — the app server and database boot script for the desktop app (docs/18 §B2), into desktop/server/:
//   app/       Next.js standalone server (server.js) + .next/static + public
//   drizzle/   migrations + custom SQL, applied by boot.cjs
//   boot.cjs   bundled scripts/desktop-boot.ts
// The installer must never carry the hosted app's secrets: they are blanked for the build, .env files are removed from
// the output, and the output is scanned for every secret value in .env / .env.local — the build fails if one is found.
import { execSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, mkdirSync } from "node:fs";
import path from "node:path";
import { parse } from "dotenv";

const root = process.cwd();
const out = path.join(root, "desktop", "server");
const SECRET_KEYS = ["DATABASE_URL", "DATABASE_DIRECT_URL", "SUPABASE_SERVICE_ROLE_KEY", "JOB_RUNNER_SECRET", "APP_SECRET", "TEST_DATABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_URL"];
const blank = Object.fromEntries(SECRET_KEYS.map((k) => [k, ""]));

const run = (cmd, env = {}) => execSync(cmd, { stdio: "inherit", env: { ...process.env, ...env } });

/**
 * pnpm's node_modules is links into .pnpm, and a package finds its dependencies only through those links (next finds
 * @swc/helpers as its neighbour inside .pnpm). Installers don't keep links — electron-builder copies each one as a
 * plain folder — so the Windows 0.2.6 server stopped at "Cannot find module '@swc/helpers/…'". This writes an
 * npm-style folder instead: real folders only, every package where Node's lookup finds it (top level, or nested under
 * the package that needs a different version), and checks each dependency resolves to the right copy.
 */
function flattenModules(src, dst) {
  const NM = `${path.sep}node_modules${path.sep}`;
  const entries = (nm) => existsSync(nm) ? readdirSync(nm).filter((n) => !n.startsWith(".")).flatMap((n) => n.startsWith("@") ? readdirSync(path.join(nm, n)).map((s) => `${n}/${s}`) : [n]) : [];
  /** a real package folder's dependencies: its neighbours in the .pnpm folder that holds it */
  const deps = (real) => { const nm = real.slice(0, real.lastIndexOf(NM) + NM.length - 1); return entries(nm).map((n) => [n, realpathSync(path.join(nm, n))]).filter(([, r]) => r !== real); };
  const placed = new Map(); // destination folder → real source folder
  /** where Node finds `name` from inside the package at `dir`: its own node_modules, then each enclosing one */
  const resolve = (dir, name) => {
    for (let cur = dir; ; ) {
      const c = path.join(cur, "node_modules", name);
      if (placed.has(c)) return placed.get(c);
      if (cur === path.dirname(dst)) return null;
      const i = cur.lastIndexOf(NM); cur = i < 0 ? path.dirname(dst) : cur.slice(0, i);
    }
  };
  const queue = [];
  const place = (at, real) => { placed.set(at, real); cpSync(real, at, { recursive: true, dereference: true }); queue.push(at); };
  for (const n of entries(src)) place(path.join(dst, n), realpathSync(path.join(src, n)));
  while (queue.length) {
    const at = queue.shift();
    for (const [name, real] of deps(placed.get(at))) {
      const found = resolve(at, name);
      if (found === real) continue;
      place(found == null ? path.join(dst, name) : path.join(at, "node_modules", name), real);
    }
  }
  for (const [at, real] of placed) for (const [name, r] of deps(real)) if (resolve(at, name) !== r) throw new Error(`node_modules: ${path.relative(dst, at)} would not find its ${name}`);
  console.log(`  ✓ node_modules: ${placed.size} packages, no links`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

console.log("▸ next build (standalone, desktop)");
rmSync(path.join(root, ".next"), { recursive: true, force: true });
run("pnpm exec next build", { ...blank, BUILD_TARGET: "desktop", APP_RUNTIME: "desktop", NEXT_TELEMETRY_DISABLED: "1" });

console.log("▸ copy server");
const standalone = path.join(root, ".next", "standalone");
// everything but node_modules as it is; node_modules is rebuilt below without links
cpSync(standalone, path.join(out, "app"), { recursive: true, dereference: true, filter: (src) => src !== path.join(standalone, "node_modules") });
flattenModules(path.join(standalone, "node_modules"), path.join(out, "app", "node_modules"));
cpSync(path.join(root, ".next", "static"), path.join(out, "app", ".next", "static"), { recursive: true });
if (existsSync(path.join(root, "public"))) cpSync(path.join(root, "public"), path.join(out, "app", "public"), { recursive: true });
// the entry the desktop shell starts: records each request's real address, then runs server.js (docs/18 §7h)
cpSync(path.join(root, "scripts", "desktop-entry.cjs"), path.join(out, "app", "entry.cjs"));
// the bundle must hold no links, and the server must load from it (it is what each installer carries)
const links = [];
const findLinks = (d) => { for (const n of readdirSync(d)) { const p = path.join(d, n); const st = lstatSync(p); if (st.isSymbolicLink()) links.push(p); else if (st.isDirectory()) findLinks(p); } };
findLinks(path.join(out, "app"));
if (links.length) { console.error(`Links left in the server bundle:\n  ${links.slice(0, 10).join("\n  ")}`); process.exit(1); }
execSync(`"${process.execPath}" -e "require('next/dist/server/next.js'); require('react-dom/server')"`, { cwd: path.join(out, "app"), stdio: "inherit", env: { ...process.env, NODE_ENV: "production" } });
console.log("  ✓ the server's modules load from the bundle");
for (const f of readdirSync(path.join(out, "app"))) if (f.startsWith(".env")) rmSync(path.join(out, "app", f), { force: true });

console.log("▸ migrations");
cpSync(path.join(root, "drizzle"), path.join(out, "drizzle"), { recursive: true });

console.log("▸ boot script");
run(`pnpm exec esbuild scripts/desktop-boot.ts --bundle --platform=node --target=node22 --format=cjs --outfile=${path.join(out, "boot.cjs")} --alias:server-only=./scripts/stubs/server-only.ts --log-level=warning`);

console.log("▸ secret scan");
const secrets = [];
for (const f of [".env", ".env.local"]) {
  if (!existsSync(path.join(root, f))) continue;
  const env = parse(readFileSync(path.join(root, f)));
  for (const k of SECRET_KEYS) if (env[k] && env[k].length >= 12) secrets.push({ k, v: env[k] });
}
let leaks = 0;
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) { walk(p); continue; }
    if (st.size > 20 * 1024 * 1024) continue;
    const text = readFileSync(p, "latin1");
    for (const s of secrets) if (text.includes(s.v)) { console.error(`  ✗ ${s.k} found in ${path.relative(root, p)}`); leaks++; }
  }
};
walk(out);
if (leaks) { console.error(`Secret scan failed: ${leaks} hit(s). Nothing from the hosted app's environment may ship in the desktop app.`); process.exit(1); }
console.log(`  ✓ no secrets (${secrets.length} values checked)`);
console.log(`Done: ${path.relative(root, out)}`);
