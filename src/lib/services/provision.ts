import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { PERMISSIONS, DEFAULT_ROLES } from "@/lib/auth/permissions";
import { DEFAULT_ROLE_HOME } from "@/lib/auth/landing-screens";
import { seedBusinessDefaults } from "./seed-defaults";

/**
 * Everything a new business needs besides itself and its first shop: the permission registry, number series, master
 * defaults (seed-defaults.ts) and the default roles. Idempotent. Used by `pnpm db:seed` and the desktop app's first-run
 * setup (lib/desktop/setup.ts).
 */
const PREFIX: Record<string, string> = { sale: "INV", sales_order: "SO", purchase: "PUR", sale_return: "CN", purchase_return: "DN", stock_adjustment: "ADJ", stock_transfer: "TR", production: "PR", expense: "EXP", receipt_voucher: "RV", payment_voucher: "PV", journal: "JV" };

export async function seedPermissionRegistry(db: Db) {
  for (const [i, p] of PERMISSIONS.entries()) {
    const [module, ...rest] = p.key.split(".");
    await db.insert(s.permissions).values({ key: p.key, module: module!, action: rest.join("."), label: p.label, groupLabel: p.group, isDangerous: !!p.dangerous, sortOrder: i })
      .onConflictDoUpdate({ target: s.permissions.key, set: { label: p.label, groupLabel: p.group, isDangerous: !!p.dangerous, sortOrder: i } });
  }
}

/**
 * `nodeCode` (desktop, docs/18 §3): every series carries the node's code — INV/26-27/S1/0001 — so a later sync with other
 * PCs or the cloud can never produce the same number twice. Without it the cloud's series (INV-2026-27-0001).
 */
export async function provisionBusiness(db: Db, businessId: number, opts: { nodeCode?: string } = {}) {
  for (const docType of [...Object.keys(PREFIX), "token"]) {
    const exists = await db.query.numberSequences.findFirst({ where: sql`business_id = ${businessId} and doc_type = ${docType}` });
    if (exists) continue;
    const token = docType === "token";
    await db.insert(s.numberSequences).values({
      businessId, docType, name: docType, isDefault: true,
      prefix: token ? "" : opts.nodeCode ? `${PREFIX[docType]}/` : `${PREFIX[docType]}-`,
      pattern: token ? "{seq}" : opts.nodeCode ? `{prefix}{fy2}/${opts.nodeCode}/{seq}` : "{prefix}{fy}-{seq}",
      seqPadding: token ? 3 : 4, resetPeriod: token ? "daily" : "fy",
    });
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
