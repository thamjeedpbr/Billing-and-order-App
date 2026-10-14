import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { ReportFilters } from "../src/lib/reports/types";
import { TAX_REPORTS } from "../src/lib/services/reports/tax";
import { PROFIT_REPORTS } from "../src/lib/services/reports/profit";

/** The tax and profit reports' SQL runs on a real database (every GST grouping) — a smoke test, skipped without one. */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;

run("tax and profit reports run", () => {
  it("every report and GST grouping returns rows without a SQL error", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    const business = (await db.select().from(schema.businesses).limit(1))[0]!;
    const user = (await db.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, business.id) }))!;
    await client.end();
    const session = { user, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [] } as unknown as Session;
    const f = (params: Record<string, string> = {}): ReportFilters => ({ from: "2020-01-01", to: "2030-12-31", range: "custom", locationId: null, params, tz: business.timeZone, sort: "", view: "", q: "" });
    for (const r of [...TAX_REPORTS, ...PROFIT_REPORTS]) {
      if (!r.run) continue;
      const groupings = r.slug.startsWith("gst-") ? ["invoice", "hsn", "rate", "customer"] : [""];
      for (const g of groupings) {
        const res = await r.run(session, f(g ? { groupBy: g } : {}));
        expect(Array.isArray(res.rows), `${r.slug} ${g}`).toBe(true);
      }
    }
  }, 120_000);
});
