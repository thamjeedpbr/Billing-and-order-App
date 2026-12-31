import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { PERMISSIONS, DEFAULT_ROLES, PERMISSION_SPLITS, PERMISSION_GRANTS_ON_ADD } from "@/lib/auth/permissions";
import { DEFAULT_ROLE_HOME } from "@/lib/auth/landing-screens";
import { seedBusinessDefaults } from "./seed-defaults";
import { seriesFor } from "./numbering";
import { SHOP_TYPES, shopTypeModules, type ShopType } from "@/lib/modules/shop-types";

/**
 * Everything a new business needs besides itself and its first shop: the permission registry, number series, master
 * defaults (seed-defaults.ts) and the default roles. Idempotent. Used by `pnpm db:seed` and the desktop app's first-run
 * setup (lib/desktop/setup.ts).
 */
const PREFIX: Record<string, string> = { sale: "INV", sales_order: "SO", purchase: "PUR", sale_return: "CN", purchase_return: "DN", stock_adjustment: "ADJ", stock_transfer: "TR", production: "PR", expense: "EXP", receipt_voucher: "RV", payment_voucher: "PV", journal: "JV" };

/**
 * Brings the permission registry to this version's PERMISSIONS. Runs on every release for every database, from far away:
 * keep it to a handful of statements, never one per permission (a round trip each made it take minutes per database).
 */
export async function seedPermissionRegistry(db: Db) {
  const known = new Set((await db.execute<{ key: string }>(sql`select key from permissions`)).map((r) => r.key));
  await db.insert(s.permissions).values(PERMISSIONS.map((p, i) => {
    const [module, ...rest] = p.key.split(".");
    return { key: p.key, module: module!, action: rest.join("."), label: p.label, groupLabel: p.group, isDangerous: !!p.dangerous, sortOrder: i };
  })).onConflictDoUpdate({ target: s.permissions.key, set: {
    label: sql`excluded.label`,
    groupLabel: sql`coalesce(excluded.group_label, ${s.permissions.groupLabel})`, // a key without a group keeps what is stored
    isDangerous: sql`excluded.is_dangerous`,
    sortOrder: sql`excluded.sort_order`,
  } });

  // the narrowing keys this seed added for the first time (an empty registry is a new database: its roles come from DEFAULT_ROLES)
  const adding = known.size ? Object.entries(PERMISSION_GRANTS_ON_ADD).filter(([k]) => !known.has(k)) : [];
  if (adding.length) {
    // one statement for all of them, so no `from` may itself be a key added here (tests/permission-registry.test.ts)
    const grants = sql`(values ${sql.join(adding.map(([k, g]) => sql`(${k}::text, ${g.from}::text)`), sql`, `)}) as g(key, held)`;
    const excepted = adding.flatMap(([k, g]) => g.exceptRoles.map((name) => sql`(${k}::text, ${name}::text)`));
    const except = excepted.length ? sql`and (g.key, r.name) not in (${sql.join(excepted, sql`, `)})` : sql``;
    await db.execute(sql`insert into role_permissions (role_id, permission_key) select r.id, g.key from roles r cross join ${grants}
      where (g.held = '*' or exists (select 1 from role_permissions rp where rp.role_id = r.id and rp.permission_key = g.held)) ${except} on conflict do nothing`);
    await db.execute(sql`insert into user_permission_overrides (user_id, permission_key, effect) select o.user_id, g.key, o.effect from user_permission_overrides o join ${grants} on o.permission_key = g.held on conflict do nothing`);
  }

  // a retired key: whoever had it gets its replacements, then it goes (the delete cascades to its grants). Idempotent:
  // once it is out of the registry nobody can hold it (foreign key), so there is nothing to ask the database.
  for (const [old, keys] of Object.entries(PERMISSION_SPLITS)) {
    if (!known.has(old)) continue;
    const replacements = sql`(values ${sql.join(keys.map((k) => sql`(${k}::text)`), sql`, `)}) as n(key)`;
    await db.execute(sql`insert into role_permissions (role_id, permission_key) select rp.role_id, n.key from role_permissions rp cross join ${replacements} where rp.permission_key = ${old} on conflict do nothing`);
    await db.execute(sql`insert into user_permission_overrides (user_id, permission_key, effect) select o.user_id, n.key, o.effect from user_permission_overrides o cross join ${replacements} where o.permission_key = ${old} on conflict do nothing`);
    await db.execute(sql`delete from permissions where key = ${old}`);
  }
}

/**
 * `nodeCode` (desktop, docs/18 §3): every series carries the node's code — INV-26-S1-0001 — so a later sync with other
 * PCs or the cloud can never produce the same number twice. Without it the cloud's series (INV-26-0001). numbering.ts
 * seriesFor.
 */
export async function provisionBusiness(db: Db, businessId: number, opts: { nodeCode?: string } = {}) {
  for (const docType of [...Object.keys(PREFIX), "token"]) {
    const exists = await db.query.numberSequences.findFirst({ where: sql`business_id = ${businessId} and doc_type = ${docType}` });
    if (exists) continue;
    const d = seriesFor(docType, opts.nodeCode);
    await db.insert(s.numberSequences).values({ businessId, docType, name: docType, isDefault: true, prefix: PREFIX[docType] ? `${PREFIX[docType]}-` : d.prefix, pattern: d.pattern, seqPadding: d.seqPadding, resetPeriod: d.resetPeriod });
  }
  await seedBusinessDefaults(db, businessId);
  for (const [name, pick] of Object.entries(DEFAULT_ROLES)) {
    let role = await db.query.roles.findFirst({ where: sql`business_id = ${businessId} and name = ${name} and deleted_at is null` });
    if (!role) [role] = await db.insert(s.roles).values({ businessId, name, isSystem: name === "Admin", homeScreen: DEFAULT_ROLE_HOME[name] ?? "auto" }).returning();
    if (name === "Admin") continue;
    const keys = PERMISSIONS.map((p) => p.key).filter(pick);
    if (keys.length) await db.insert(s.rolePermissions).values(keys.map((k) => ({ roleId: role!.id, permissionKey: k }))).onConflictDoNothing();
  }
}

/**
 * docs/25 §3.1: a new business's shop type — records it, switches its modules on and adds the starter categories that
 * are missing. Only for a business being set up: it replaces the module switches.
 */
export async function applyShopType(db: Db, businessId: number, type: ShopType, opts: { keep?: Record<string, boolean> } = {}) {
  // `keep`: the business's own switches when the type changes later — the new type only switches modules on (docs/25 §3.1)
  const preset = shopTypeModules(type);
  const enabledModules = opts.keep ? Object.fromEntries(Object.keys(preset).map((k) => [k, Boolean(preset[k] || opts.keep![k])])) : preset;
  await db.update(s.businesses).set({ shopType: type, enabledModules, updatedAt: new Date() }).where(sql`id = ${businessId}`);
  for (const [i, name] of SHOP_TYPES[type].categories.entries()) {
    const has = await db.query.categories.findFirst({ where: sql`business_id = ${businessId} and name = ${name} and deleted_at is null` });
    if (!has) await db.insert(s.categories).values({ businessId, name, sortOrder: i });
  }
}
