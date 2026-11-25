/**
 * A0 spike, step 1: bring an empty PGlite database up to the app's schema exactly as a shop PC does on first start
 * (scripts/desktop-boot.ts bootSchema: every Drizzle migration, drizzle/custom/*.sql, the permission registry, the
 * sync node). Run pg-server.mjs first.
 *
 *   SPIKE_DB=postgres://postgres:postgres@127.0.0.1:55440/postgres \
 *     pnpm exec tsx --tsconfig tsconfig.probe.json spikes/android-offline/01-migrate.ts      (from the repo root)
 */
import path from "node:path";
import postgres from "postgres";
import { bootSchema } from "../../scripts/desktop-boot";

const url = process.env.SPIKE_DB;
if (!url || !/@127\.0\.0\.1:/.test(url)) throw new Error("SPIKE_DB must be the PGlite socket on 127.0.0.1");

async function main(url: string) {
  const t0 = performance.now();
  await bootSchema(url, path.join(process.cwd(), "drizzle"), "P1");
  const ms = Math.round(performance.now() - t0);

  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
  const [v] = await sql`select version() as v`;
  const [c] = await sql`select
    (select count(*)::int from drizzle.__drizzle_migrations) as migrations,
    (select count(*)::int from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE') as tables,
    (select count(*)::int from pg_trigger where not tgisinternal) as triggers,
    (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public') as functions,
    (select count(*)::int from pg_policies) as policies,
    (select count(*)::int from permissions) as permissions`;
  console.log(JSON.stringify({ ok: true, ms, version: v!.v, ...c }, null, 2));
  await sql.end();
}
main(url).catch((e) => { console.error("FAILED:", e); process.exit(1); });
