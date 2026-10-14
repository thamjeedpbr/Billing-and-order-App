// pnpm build:desktop — the app server and database boot script for the desktop app (docs/18 §B2), into desktop/server/:
//   app/       Next.js standalone server (server.js) + .next/static + public
//   drizzle/   migrations + custom SQL, applied by boot.cjs
//   boot.cjs   bundled scripts/desktop-boot.ts
// The installer must never carry the hosted app's secrets: they are blanked for the build, .env files are removed from
// the output, and the output is scanned for every secret value in .env / .env.local — the build fails if one is found.
import { execSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, mkdirSync } from "node:fs";
import path from "node:path";
import { parse } from "dotenv";

const root = process.cwd();
const out = path.join(root, "desktop", "server");
const SECRET_KEYS = ["DATABASE_URL", "DATABASE_DIRECT_URL", "SUPABASE_SERVICE_ROLE_KEY", "JOB_RUNNER_SECRET", "APP_SECRET", "TEST_DATABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_URL"];
const blank = Object.fromEntries(SECRET_KEYS.map((k) => [k, ""]));

const run = (cmd, env = {}) => execSync(cmd, { stdio: "inherit", env: { ...process.env, ...env } });

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

console.log("▸ next build (standalone, desktop)");
rmSync(path.join(root, ".next"), { recursive: true, force: true });
run("pnpm exec next build", { ...blank, BUILD_TARGET: "desktop", APP_RUNTIME: "desktop", NEXT_TELEMETRY_DISABLED: "1" });

console.log("▸ copy server");
const standalone = path.join(root, ".next", "standalone");
cpSync(standalone, path.join(out, "app"), { recursive: true, dereference: true });
cpSync(path.join(root, ".next", "static"), path.join(out, "app", ".next", "static"), { recursive: true });
if (existsSync(path.join(root, "public"))) cpSync(path.join(root, "public"), path.join(out, "app", "public"), { recursive: true });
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
