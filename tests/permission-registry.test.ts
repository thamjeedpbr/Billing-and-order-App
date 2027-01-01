import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/lib/db/schema";
import type { Db } from "../src/lib/db/client";
import { migrateDatabase } from "../src/lib/db/migrate";
import { PERMISSIONS, PERMISSION_GRANTS_ON_ADD, PERMISSION_SPLITS } from "../src/lib/auth/permissions";
import { provisionBusiness, seedPermissionRegistry } from "../src/lib/services/provision";

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL; // the test database (setup-db.ts)

const ROLLBACK = new Error("rollback");

/** The registry seed as it was: one statement per permission. Slow over a network, but it says what the result must be. */
async function seedOneByOne(db: Db) {
  const known = new Set((await db.execute<{ key: string }>(sql`select key from permissions`)).map((r) => r.key));
  const adding = known.size ? Object.keys(PERMISSION_GRANTS_ON_ADD).filter((k) => !known.has(k)) : [];
  for (const [i, p] of PERMISSIONS.entries()) {
    const [module, ...rest] = p.key.split(".");
    await db.insert(schema.permissions).values({ key: p.key, module: module!, action: rest.join("."), label: p.label, groupLabel: p.group, isDangerous: !!p.dangerous, sortOrder: i })
      .onConflictDoUpdate({ target: schema.permissions.key, set: { label: p.label, groupLabel: p.group, isDangerous: !!p.dangerous, sortOrder: i } });
  }
  for (const k of adding) {
    const { from, exceptRoles } = PERMISSION_GRANTS_ON_ADD[k]!;
    const except = exceptRoles.length ? sql`and r.name not in (${sql.join(exceptRoles.map((n) => sql`${n}`), sql`, `)})` : sql``;
    if (from === "*") { await db.execute(sql`insert into role_permissions (role_id, permission_key) select r.id, ${k} from roles r where true ${except} on conflict do nothing`); continue; }
    await db.execute(sql`insert into role_permissions (role_id, permission_key) select rp.role_id, ${k} from role_permissions rp join roles r on r.id = rp.role_id where rp.permission_key = ${from} ${except} on conflict do nothing`);
    await db.execute(sql`insert into user_permission_overrides (user_id, permission_key, effect) select user_id, ${k}, effect from user_permission_overrides where permission_key = ${from} on conflict do nothing`);
  }
  for (const [old, keys] of Object.entries(PERMISSION_SPLITS)) {
    for (const k of keys) {
      await db.execute(sql`insert into role_permissions (role_id, permission_key) select role_id, ${k} from role_permissions where permission_key = ${old} on conflict do nothing`);
      await db.execute(sql`insert into user_permission_overrides (user_id, permission_key, effect) select user_id, ${k}, effect from user_permission_overrides where permission_key = ${old} on conflict do nothing`);
    }
    await db.execute(sql`delete from permissions where key = ${old}`);
  }
}

describe("permission registry seed", () => {
  it("can add everything in one statement: no key twice, no grant that waits for another", () => {
    const keys = PERMISSIONS.map((p) => p.key);
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
    expect(Object.entries(PERMISSION_GRANTS_ON_ADD).filter(([, g]) => g.from in PERMISSION_GRANTS_ON_ADD)).toEqual([]);
  });

  it.skipIf(!url)("gives the same rows and grants as one statement per key, in a few statements", { timeout: 120_000 }, async () => {
    const name = `bo_perms_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    const u = new URL(url!);
    u.pathname = `/${name}`;
    const client = postgres(u.toString(), { max: 1, prepare: false, onnotice: () => {} });
    let queries = 0;
    const db = drizzle(client, { schema, casing: "snake_case", logger: { logQuery: () => { queries++; } } }) as unknown as Db;
    try {
      await migrateDatabase(client);
      const state = async (q: Db = db) => ({
        permissions: [...await q.execute(sql`select * from permissions order by key`)],
        roles: [...await q.execute(sql`select r.name, rp.permission_key from role_permissions rp join roles r on r.id = rp.role_id order by 1, 2, r.id`)],
        overrides: [...await q.execute(sql`select user_id, permission_key, effect from user_permission_overrides order by 1, 2`)],
      });
      /** Runs `seed` on the database as it is now, reports the result, and puts everything back. */
      const outcome = async (seed: (db: Db) => Promise<void>) => {
        let result: { count: number; state: Awaited<ReturnType<typeof state>> } | undefined;
        await db.transaction(async (tx) => {
          queries = 0;
          await seed(tx as unknown as Db);
          const count = queries;
          result = { count, state: await state(tx as unknown as Db) };
          throw ROLLBACK;
        }).catch((e) => { if (e !== ROLLBACK) throw e; });
        return result!;
      };
      const compare = async () => {
        const before = await outcome(seedOneByOne), after = await outcome(seedPermissionRegistry);
        expect(after.state).toEqual(before.state);
        return { ...after, was: before.count };
      };

      // straight after the migrations, which add a few keys themselves; then an empty registry
      expect((await compare()).count).toBeLessThanOrEqual(4);
      await client`delete from permissions`;
      const empty = await compare();
      expect(empty.state.permissions).toHaveLength(PERMISSIONS.length);
      expect(empty.count).toBe(2);

      await seedPermissionRegistry(db);
      const [biz] = await db.insert(schema.businesses).values({ name: "Registry Shop" }).returning();
      await provisionBusiness(db, biz!.id);
      const people = await db.insert(schema.users).values(["allowed", "denied", "mixed"].map((username) => ({ authUserId: crypto.randomUUID(), businessId: biz!.id, username, firstName: username }))).returning();
      const [allowed, denied, mixed] = people.map((p) => p.id);

      // an up-to-date one: nothing changes
      const now = await state();
      const same = await compare();
      expect(same.state).toEqual(now);
      expect(same.count).toBe(2);

      // one from before every key of PERMISSION_GRANTS_ON_ADD, still with a retired key and with old labels
      const added = Object.keys(PERMISSION_GRANTS_ON_ADD);
      await client`delete from permissions where key in ${client(added)}`;
      await client`update permissions set label = 'old', group_label = 'old', is_dangerous = not is_dangerous, sort_order = 9999, description = 'kept' where key like 'sale.%'`;
      await client`insert into permissions (key, module, action, label) values ('ecommerce.manage', 'ecommerce', 'manage', 'old')`;
      await client`insert into roles (business_id, name) values (${biz!.id}, 'Holds everything'), (${biz!.id}, 'Holds nothing')`;
      const held = [...new Set(Object.values(PERMISSION_GRANTS_ON_ADD).map((g) => g.from)), "ecommerce.manage"].filter((k) => k !== "*");
      // Cashier holds them too, so the exceptRoles matter
      await client`insert into role_permissions (role_id, permission_key) select r.id, p.key from roles r, permissions p where r.name in ('Holds everything', 'Cashier') and p.key in ${client(held)} on conflict do nothing`;
      await client`insert into user_permission_overrides (user_id, permission_key, effect) select u.id, p.key, case when u.id = ${denied!} then 'deny' else 'allow' end from users u, permissions p where u.id in ${client([allowed!, denied!])} and p.key in ${client(held)}`;
      // someone who already has their own answer for a replacement key keeps it
      await client`insert into user_permission_overrides (user_id, permission_key, effect) values (${mixed!}, 'ecommerce.manage', 'allow'), (${mixed!}, 'ecommerce.catalog', 'deny')`;
      const missing = await compare();
      expect(missing.count).toBeLessThanOrEqual(7);
      expect(missing.was).toBeGreaterThan(PERMISSIONS.length);
      const has = (role: string, key: string) => missing.state.roles.some((r) => r.name === role && r.permission_key === key);
      expect(added.filter((k) => !has("Holds everything", k))).toEqual([]);
      expect(added.filter((k) => has("Holds nothing", k))).toEqual(["hrm.self"]);
      expect(has("Cashier", "purchase.attach_bill")).toBe(true);
      expect(has("Cashier", "payment.pay_supplier")).toBe(false);
      expect(missing.state.overrides).toContainEqual({ user_id: String(mixed), permission_key: "ecommerce.catalog", effect: "deny" });
      expect(missing.state.permissions.some((p) => p.key === "ecommerce.manage")).toBe(false);

      // a second run after it leaves everything alone
      await seedPermissionRegistry(db);
      const settled = await state();
      await seedPermissionRegistry(db);
      expect(await state()).toEqual(settled);
    } finally {
      await client.end({ timeout: 5 });
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end({ timeout: 5 });
    }
  });
});
