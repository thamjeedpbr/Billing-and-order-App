import "../src/lib/env/load";
import { readdirSync, readFileSync } from "node:fs";
import postgres from "postgres";
import { ensureWebNode } from "../src/lib/sync/node";

/**
 * pnpm db:custom — after `pnpm db:migrate` on the control database (CI deploy): the idempotent custom SQL in
 * drizzle/custom/ (functions, RLS, stock guards, sync change log) and sync node "W". Business databases get the same
 * from `db:migrate:tenants`. Unlike `db:seed`, it creates no demo data.
 */
async function main() {
  const sql = postgres(process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL!, { prepare: false, max: 1, onnotice: () => {} });
  for (const f of readdirSync("drizzle/custom").filter((f) => f.endsWith(".sql")).sort()) {
    await sql.unsafe(readFileSync(`drizzle/custom/${f}`, "utf8"));
    console.log(`applied ${f}`);
  }
  await ensureWebNode(sql);
  await sql.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
