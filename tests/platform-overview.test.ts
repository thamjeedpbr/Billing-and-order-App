import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";

/**
 * Super admin read models (docs/19 §9) on a control database of its own: the businesses list and its status tabs, the
 * dashboard (needs attention, renewals, money), payments, PCs & keys, activity, the top-band counts, and one business's
 * page data. The real queries run; only the super admin check is stubbed.
 */
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), requireSuperAdmin: async () => ({}) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };
const DAY = 86_400_000;

run("super admin overview", () => {
  it("lists, counts and explains every business", async () => {
    const name = `bo_ov_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    const sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      await migrateDatabase(sql);
      const { getControlDb } = await import("../src/lib/db/client");
      const s = await import("../src/lib/db/schema");
      const ov = await import("../src/lib/services/platform-overview");
      const db = await getControlDb();

      const [me] = await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: null, username: "root", firstName: "Thamjeed", isSuperAdmin: true }).returning();
      const [pro] = await db.insert(s.plans).values({ name: "Pro", price: "1500", period: "monthly", graceDays: 7, trialDays: 14 }).returning();
      const [yearly] = await db.insert(s.plans).values({ name: "Pro yearly", price: "12000", period: "yearly", graceDays: 7 }).returning();
      const biz = async (n: string, active = true) => (await db.insert(s.businesses).values({ name: n, isActive: active }).returning())[0]!;
      const paying = await biz("Paying Shop"), due = await biz("Due Shop"), trial = await biz("Trial Shop"), off = await biz("Off Shop", false), none = await biz("No Plan Shop"), offline = await biz("Offline Shop");
      const subOf = async (b: { id: number }, planId: number, status: string, endInDays: number) =>
        (await db.insert(s.subscriptions).values({ businessId: b.id, planId, status, periodEnd: new Date(Date.now() + endInDays * DAY), devicesAllowed: 2 }).returning())[0]!;
      const pSub = await subOf(paying, yearly!.id, "active", 20);   // renews within 30 days
      await subOf(due, pro!.id, "active", -2);                       // ended 2 days ago, 7 days grace → payment due
      await subOf(trial, pro!.id, "trial", 3);                       // trial ending this week
      await subOf(off, pro!.id, "active", 100);
      await db.insert(s.tenantDatabases).values({ businessId: offline.id, kind: "offline", status: "ready" });
      await db.insert(s.subscriptionPayments).values({ subscriptionId: pSub.id, amount: "12000", method: "upi", reference: "UTR123", paidAt: new Date(), periods: 1, recordedBy: me!.id });
      await db.insert(s.devices).values({ businessId: paying.id, machineHash: "a".repeat(64), name: "Counter 1", tokenHash: "t1", activatedVia: "key", lastSeenAt: new Date(Date.now() - 12 * DAY) });
      await db.insert(s.activationKeys).values({ businessId: paying.id, keyHash: "k1", hint: "AB12", usesAllowed: 1 });
      await db.insert(s.auditLogs).values({ businessId: paying.id, userId: me!.id, entity: "subscription", entityId: pSub.id, action: "payment_recorded", changes: { amount: "12000" } });

      // the list: every business, its standing and where its data is
      const rows = await ov.listBusinessesAdmin();
      expect(rows).toHaveLength(6);
      const by = (b: { id: number }) => rows.find((r) => r.id === b.id)!;
      expect(by(paying).sub.state).toBe("active");
      expect(by(paying).pcs).toBe(1);
      expect(by(due).sub.state).toBe("past_due");
      expect(by(trial).sub.state).toBe("trial");
      expect(by(none).sub.state).toBe("unmanaged");
      expect(by(offline).data_kind).toBe("offline");
      expect(by(paying).locations).toBe(0);
      // status tabs
      const tab = (t: Parameters<typeof ov.inTab>[1]) => rows.filter((r) => ov.inTab(r, t)).map((r) => r.name).sort();
      expect(tab("paying")).toEqual(["Paying Shop"]);
      expect(tab("due")).toEqual(["Due Shop"]);
      expect(tab("trial")).toEqual(["Trial Shop"]);
      expect(tab("off")).toEqual(["Off Shop"]);
      expect(tab("noplan").sort()).toEqual(["No Plan Shop", "Offline Shop"]);

      // the top band: 6 businesses, 1 with a payment due
      expect(await ov.adminCounts()).toEqual({ businesses: 6, due: 1, databases: 0 }); // and no database getting full

      // the dashboard
      const d = await ov.adminDashboard();
      expect(d.kpi).toMatchObject({ businesses: 6, paying: 2, trial: 1, due: 1, off: 1, collected: "12000.0000", collectedCount: 1 });
      expect(d.kpi.monthly).toBe("2500");        // 12000 / 12 + 1500 (the due shop still counts as paying)
      expect(d.kpi.outstanding).toBe("1500");
      expect(d.attention.map((a) => a.why)).toEqual(expect.arrayContaining(["Payment due", "Trial ends in 3 days", "PC not seen for 10+ days"]));
      expect(d.renewing.map((r) => r.name)).toEqual(["Paying Shop"]);
      expect(d.data).toEqual({ own: 0, main: 5, offline: 1, attention: 0 });

      // payments, PCs & keys, activity
      expect((await ov.recentPayments(10, "utr1")).map((p) => p.business)).toEqual(["Paying Shop"]);
      expect((await ov.paymentTotals()).this_month).toBe("12000.0000");
      const pcs = await ov.listDevicesAndKeys();
      expect(pcs.devices.map((x) => x.name)).toEqual(["Counter 1"]);
      expect(pcs.devices[0]!.quiet).toBe(true); // last seen 12 days ago
      expect(pcs.keys.map((x) => x.hint)).toEqual(["AB12"]);
      const act = await ov.listActivity({ businessId: paying.id });
      expect(act).toHaveLength(1);
      expect(ov.describeActivity(act[0]!)).toBe("recorded a payment of ₹12,000");

      // one business's page (its data is in this database)
      const { getBusinessAdmin } = await import("../src/lib/services/platform");
      const page = await getBusinessAdmin(paying.id);
      expect(page?.usage).toMatchObject({ users: 0, locations: 0, lastSale: null, salesThisMonth: 0 });
      expect(page?.usersUnreadable).toBe(false);
    } finally {
      await sql.end();
      await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 120_000);
});
