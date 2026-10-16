import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import postgres from "postgres";

/**
 * D2 (docs/20 §6): a business that lives in the control database is moved into its own database — every row, checked
 * table by table — and then opens there; another business stays put; the old copy can be removed; and its export file
 * restores into a fresh database (the desktop restore). Databases are created and dropped here.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("moving a business to its own database", () => {
  it("copies every row, switches over, keeps the other business, and exports a restorable file", async () => {
    const stamp = Date.now();
    const names = { ctl: `bo_mctl_${stamp}`, dst: `bo_mdst_${stamp}`, restored: `bo_mres_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = dbUrl(names.ctl);
    process.env.DATABASE_DIRECT_URL = dbUrl(names.ctl);
    process.env.DB_CRED_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
    const dir = mkdtempSync(path.join(os.tmpdir(), "bo-move-"));
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { moveBusiness, removeMovedRows, exportBusinessStream, businessTables } = await import("../src/lib/services/tenant-move");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { withBusiness } = await import("../src/lib/db/tenant");
      const { getDb, getControlDb } = await import("../src/lib/db/client");
      const { restore } = await import("../scripts/desktop-boot");
      const s = await import("../src/lib/db/schema");
      const { eq } = await import("drizzle-orm");

      const ctlSql = postgres(dbUrl(names.ctl), { max: 1, onnotice: () => {} });
      await migrateDatabase(ctlSql);
      const control = await getControlDb();
      await seedPermissionRegistry(control as never);
      // two businesses in the control database, the first with some data
      const [a] = await control.insert(s.businesses).values({ name: "Moving Shop" }).returning();
      const [b] = await control.insert(s.businesses).values({ name: "Staying Shop" }).returning();
      for (const x of [a!, b!]) {
        await provisionBusiness(control as never, x.id);
        await control.insert(s.locations).values({ businessId: x.id, name: `${x.name} counter` });
        await control.insert(s.contacts).values({ businessId: x.id, kind: "customer", displayName: `Customer of ${x.name}`, mobile: `9${x.id}0000000` });
      }
      await control.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: a!.id, username: "owner", firstName: "A" });
      const [unit] = await control.select({ id: s.units.id }).from(s.units).where(eq(s.units.businessId, a!.id)).limit(1);
      await control.insert(s.products).values({ businessId: a!.id, name: "Moving product", sku: "MV1", unitId: unit!.id });

      // every table is accounted for
      const plan = await businessTables(ctlSql, a!.id);
      expect(plan.find((p) => p.table === "document_lines")?.where).toContain("documents");

      const r = await moveBusiness(a!.id, dbUrl(names.dst), null);
      expect(r.rows).toBeGreaterThan(20);

      // the business now opens its own database, with its rows; the other one stays in the control database
      const contactsOf = (bid: number | null) => withBusiness(bid, async () => (await getDb()).select({ name: s.contacts.displayName, bid: s.contacts.businessId }).from(s.contacts));
      // (provisioning also makes the walk-in customer)
      const ofA = await contactsOf(a!.id);
      expect(ofA.every((c) => c.bid === a!.id)).toBe(true);
      expect(ofA.map((c) => c.name)).toContain("Customer of Moving Shop");
      expect(ofA.map((c) => c.name)).not.toContain("Customer of Staying Shop");
      const productsA = await withBusiness(a!.id, async () => (await getDb()).select({ name: s.products.name }).from(s.products));
      expect(productsA.map((p) => p.name)).toEqual(["Moving product"]);
      // identity sequences continue after the copied ids
      const [newContact] = await withBusiness(a!.id, async () => (await getDb()).insert(s.contacts).values({ businessId: a!.id, kind: "customer", displayName: "New after move", mobile: "9888800000" }).returning({ id: s.contacts.id }));
      expect(newContact!.id).toBeGreaterThan(0);
      // moving again is refused
      await expect(moveBusiness(a!.id, dbUrl(names.dst), null)).rejects.toThrow(/already has its own database/);

      // old copy removed from the control database; the other business and A's directory record stay
      await removeMovedRows(a!.id);
      const left = await ctlSql<{ n: number }[]>`select count(*)::int as n from contacts where business_id = ${a!.id}`;
      expect(left[0]!.n).toBe(0);
      expect((await ctlSql<{ n: number }[]>`select count(*)::int as n from contacts where business_id = ${b!.id}`)[0]!.n).toBeGreaterThanOrEqual(1);
      expect((await ctlSql<{ n: number }[]>`select count(*)::int as n from businesses where id = ${a!.id}`)[0]!.n).toBe(1);

      // export from its own database, restore into a fresh one
      const chunks: Uint8Array[] = [];
      const reader = (await exportBusinessStream(a!.id)).getReader();
      for (let x = await reader.read(); !x.done; x = await reader.read()) chunks.push(x.value);
      const file = path.join(dir, "a.backup.gz");
      writeFileSync(file, Buffer.concat(chunks.map((c) => Buffer.from(c))));
      await restore(dbUrl(names.restored), file);
      const res = postgres(dbUrl(names.restored), { max: 1, onnotice: () => {} });
      const restored = (await res<{ d: string }[]>`select display_name as d from contacts order by id`).map((x) => x.d);
      expect(restored).toEqual(expect.arrayContaining(["Customer of Moving Shop", "New after move"]));
      expect(restored).not.toContain("Customer of Staying Shop");
      expect((await res<{ n: number }[]>`select count(*)::int as n from permissions`)[0]!.n).toBeGreaterThan(100);
      await res.end();
      await ctlSql.end();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await new Promise((r) => setTimeout(r, 300));
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 180_000);
});
