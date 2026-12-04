import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { countryByCode } from "../src/lib/countries";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx, getControlDb: async () => h.tx }));
vi.mock("@/lib/db/log", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/log")>()), logPlatform: async () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), requireSuperAdmin: async () => ({ user: { id: 1, isSuperAdmin: true } }) }));

import { adminAssignEinv, adminEinvBusinessView, adminEinvOverview, adminSaveEinvAccount, adminSaveEinvProvider, adminTestEinvAccount } from "../src/lib/services/uae-einv-admin";
import { companyEinvView, saveCompanyProvider, einvRoute } from "../src/lib/services/uae-einv";

/**
 * docs/37 §12 — Super admin chooses each UAE company's e-invoicing provider: the catalogue is seeded once, our practice
 * account is added, a company is put on Quikpair's provider, then on its own provider with the keys left to the company,
 * which enters them in its Settings. Non-UAE businesses are refused. One rolled-back transaction.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const ok = <T,>(r: { ok: true; data: T } | { ok: false; error: { message: string } }): T => { if (!r.ok) throw new Error(r.error.message); return r.data; };

run("UAE e-invoicing — Super admin", () => {
  it("catalogue, accounts, assignment, company keys", async () => {
    process.env.DB_CRED_KEY ||= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const bid = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!.id;
        // not in the UAE: refused
        await tx.execute(sql`update businesses set country_id = ${countryByCode("IN")!.id} where id = ${bid}`);
        expect((await adminAssignEinv({ businessId: bid, mode: "off" }) as { ok: boolean }).ok).toBe(false);
        await tx.execute(sql`update businesses set country_id = ${countryByCode("AE")!.id}, tax_number_1 = '100223344500003',
          settings = coalesce(settings, '{}'::jsonb) || '{"tax":{"system":"vat"}}'::jsonb where id = ${bid}`);

        // the list: 91 + practice, seeded once
        const o = await adminEinvOverview();
        expect(o.providers).toHaveLength(92);
        expect(o.companies.find((c) => c.id === bid)).toMatchObject({ mode: null, participantId: "0235:1002233445" });
        await adminEinvOverview();
        expect((await tx.execute(sql`select count(*)::int as n from einv_providers`))[0]).toMatchObject({ n: 92 });
        const practice = o.providers.find((p) => p.code === "practice")!;
        const flick = o.providers.find((p) => p.code === "flick")!;
        const zoho = o.providers.find((p) => p.code === "zoho")!;

        // Flick set up by form — pure data
        ok(await adminSaveEinvProvider({ id: flick.id, name: flick.name, mofNo: 29, support: "setup", adapter: "generic", enabled: true,
          generic: { baseUrl: "https://api.flick.test/v3", testBaseUrl: "", sendPath: "/documents", statusPath: "/documents/{id}", authType: "api_key", apiKeyHeader: "x-flick-auth-key",
            tokenUrl: "", scope: "", body: "xml", jsonField: "document", extraHeaders: "", idPath: "id", statusField: "exchange_status", errorsPath: "errors", deliveredWords: "", rejectedWords: "" } }));

        // our practice account: no key needed; a Zoho account is refused
        const acct = ok(await adminSaveEinvAccount({ providerId: practice.id, env: "test", label: "Practice", warnPct: 80, username: "", apiKeyHeader: "", participantId: "", secret: "", off: false }));
        expect((await adminSaveEinvAccount({ providerId: zoho.id, env: "live", label: "Z", warnPct: 80, username: "", apiKeyHeader: "", participantId: "", secret: "k", off: false }) as { ok: boolean }).ok).toBe(false);
        expect(ok(await adminTestEinvAccount({ id: acct.id }))).toMatchObject({ ok: true });

        // Quikpair's provider, locked
        ok(await adminAssignEinv({ businessId: bid, mode: "quikpair", accountId: acct.id, lockedByAdmin: true, billing: "per_bill", pricePerBill: "0.25", revenueGroup: "small" }));
        const biz = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        expect(await einvRoute(biz)).toMatchObject({ kind: "account", mode: "quikpair", problems: [] });
        expect(await companyEinvView(biz)).toMatchObject({ mode: "quikpair", canEdit: false, locked: true, provider: { name: practice.name }, participantId: "0235:1002233445" });
        await expect(saveCompanyProvider(biz, 1, { providerId: flick.id, env: "live", username: "", participantId: "", secret: "k" })).rejects.toThrow(/set up by Quikpair/);

        // its own provider, keys by the company
        ok(await adminAssignEinv({ businessId: bid, mode: "own", own: { providerId: flick.id, env: "live", username: "", apiKeyHeader: "", participantId: "", secret: "" }, keysBy: "company" }));
        const v = await adminEinvBusinessView(bid);
        expect(v.assignment).toMatchObject({ mode: "own", keysBy: "company", previousAccountId: acct.id });
        expect(v.current).toMatchObject({ provider: flick.name, hasSecret: false });
        expect(await einvRoute(biz)).toMatchObject({ kind: "account", mode: "own", problems: ["The API key"] });
        const cv = await companyEinvView(biz);
        expect(cv).toMatchObject({ mode: "own", canEdit: true });
        expect(cv!.providers.length).toBeGreaterThan(80);
        await expect(saveCompanyProvider(biz, 1, { providerId: zoho.id, env: "live", username: "", participantId: "", secret: "k" })).rejects.toThrow(/own software/);
        await saveCompanyProvider(biz, 1, { providerId: flick.id, env: "live", username: "", participantId: "", secret: "flick-key" });
        expect(await einvRoute(biz)).toMatchObject({ kind: "account", problems: [] });
        // the key is sealed, never in clear
        const [row] = await tx.execute<{ c: string }>(sql`select credentials_sealed as c from einv_accounts where business_id = ${bid} and owner = 'business'`);
        expect(row!.c).not.toContain("flick-key");

        // not yet
        ok(await adminAssignEinv({ businessId: bid, mode: "off" }));
        expect(await einvRoute(biz)).toMatchObject({ kind: "off" });
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  }, 60000);
});
