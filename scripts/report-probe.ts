/**
 * Run a report from the command line against DATABASE_URL, as the demo owner with every permission:
 *   pnpm report:probe <slug> [range=month|today|...] [from=YYYY-MM-DD] [to=...] [locationId=1] [key=value ...]
 * Prints KPIs, columns, the first rows and the totals. Used to validate a report's SQL before it is wired to a page.
 * `tsconfig.probe.json` maps `server-only` to an empty stub so the services load outside Next.
 */
import "../src/lib/env/load";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import { getReport, REPORTS } from "../src/lib/reports/registry";
import { readFilters, runReport } from "../src/lib/reports/run";
import type { Session } from "../src/lib/auth/session";

async function main() {
  const [slug, ...rest] = process.argv.slice(2);
  if (!slug) { console.log("Reports:", REPORTS.map((r) => r.slug).join(", ")); process.exit(0); }
  const sp: Record<string, string> = {};
  for (const kv of rest) { const [k, v] = kv.split("="); if (k && v !== undefined) sp[k] = v; }

  const client = postgres(process.env.DATABASE_URL!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  const business = (await db.select().from(schema.businesses).limit(1))[0]!;
  const user = (await db.select().from(schema.users).where(eq(schema.users.businessId, business.id)).limit(1))[0]!;
  const session: Session = { user: { ...user, authUserId: user.authUserId ?? "" }, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set(), locationIds: [], start: { homeScreen: "auto", posUiMode: null } };

  const report = getReport(slug);
  if (!report || !report.run) { console.error(`No such report: ${slug}`); process.exit(1); }
  const params = await (report.params?.(session) ?? Promise.resolve([]));
  const f = readFilters(session, report, sp, params);
  const t0 = Date.now();
  const res = await runReport(session, report, f);
  console.log(`${report.title}  [${f.from || "…"} → ${f.to || "…"}]  params=${JSON.stringify(f.params)}  ${Date.now() - t0} ms`);
  if (res.kpis?.length) console.log("KPIs:", res.kpis.map((k) => `${k.label}=${k.value}`).join("  "));
  if (res.note) console.log("Note:", res.note);
  console.log("Columns:", res.columns.map((c) => `${c.key}${c.kind ? `:${c.kind}` : ""}`).join(" | "));
  console.table(res.rows.slice(0, Number(sp.limit ?? 8)).map((r) => Object.fromEntries(res.columns.map((c) => [c.key, r[c.key]]))));
  console.log(`${res.rows.length} rows${res.truncated ? " (truncated)" : ""}; totals:`, res.totals === null ? "none" : res.totals ?? "(auto-summed)");
  await client.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
