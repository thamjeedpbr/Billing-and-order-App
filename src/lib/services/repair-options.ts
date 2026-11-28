import "server-only";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import type { Session } from "@/lib/auth/session";
import { customerBalanceSql } from "./customer-balance";
import { repairUsers } from "./repair";
import { usedDeviceSettings } from "./used-devices-config";
import { agentModeOf } from "@/lib/commission-rules";
import { myAccountsWhere } from "@/lib/auth/locations";

/** Read-only lists the repair screens need: payment methods and accounts, customers, locations, users. */
export async function repairPayOptions(session: Session) {
  const db = await getDb(); const bid = session.business!.id;
  const [methods, accounts] = await Promise.all([
    db.select({ id: s.paymentMethods.id, name: s.paymentMethods.name, kind: s.paymentMethods.kind, code: s.paymentMethods.code, defaultAccountId: s.paymentMethods.defaultAccountId, accountTypeId: s.paymentMethods.accountTypeId })
      .from(s.paymentMethods).where(and(eq(s.paymentMethods.businessId, bid), isNull(s.paymentMethods.deletedAt), eq(s.paymentMethods.isActive, true))).orderBy(s.paymentMethods.sortOrder),
    db.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, accountTypeId: s.paymentAccounts.accountTypeId, accountTypeName: s.accountTypes.name })
      .from(s.paymentAccounts).leftJoin(s.accountTypes, eq(s.accountTypes.id, s.paymentAccounts.accountTypeId))
      .where(and(eq(s.paymentAccounts.businessId, bid), myAccountsWhere(session), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false))).orderBy(s.paymentAccounts.name),
  ]);
  return { methods, accounts };
}

export async function repairFormOptions(session: Session) {
  const db = await getDb(); const bid = session.business!.id;
  const [customers, locs, users, pay] = await Promise.all([
    db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, isDefault: s.contacts.isDefault, creditLimit: s.contacts.creditLimit,
      due: sql<string>`round(${customerBalanceSql(s.contacts.id)}, 2)::text` })
      .from(s.contacts).where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isActive, true), eq(s.contacts.isDefault, false), or(eq(s.contacts.kind, "customer"), eq(s.contacts.kind, "both")), sql`coalesce(${s.contacts.code}, '') <> 'OWN-SHOP'`))
      .orderBy(s.contacts.displayName).limit(3000),
    db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(s.locations.id),
    repairUsers(session),
    repairPayOptions(session),
  ]);
  const locations = session.permissions.has("location.access_all") ? locs : locs.filter((l) => session.locationIds.includes(l.id));
  return { customers, locations, users, ...pay, defaultLocationId: session.user.defaultLocationId && locations.some((l) => l.id === session.user.defaultLocationId) ? session.user.defaultLocationId : locations[0]?.id ?? null };
}

/** The shops this user may see (the list's location filter). */
export async function repairLocations(session: Session) {
  const db = await getDb();
  const locs = await db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, session.business!.id), isNull(s.locations.deletedAt))).orderBy(s.locations.id);
  return session.permissions.has("location.access_all") ? locs : locs.filter((l) => session.locationIds.includes(l.id));
}

/** Staff who may be a job's commission agent (docs/30 §2): none when commissions are off or the biller always earns. */
export async function repairAgents(session: Session) {
  if (!session.business!.enabledModules?.commissions) return [];
  const mode = agentModeOf(session.business!.settings);
  if (mode === "logged_in_user") return [];
  const rows = await (await getDb()).select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName, agent: s.users.isCommissionAgent }).from(s.users)
    .where(and(eq(s.users.businessId, session.business!.id), isNull(s.users.deletedAt), eq(s.users.isActive, true))).orderBy(s.users.firstName);
  return rows.filter((u) => mode !== "dedicated_agents" || u.agent).map((u) => ({ id: u.id, name: `${u.first} ${u.last ?? ""}`.trim() }));
}

/** Device types for a repair job: the used-devices types that are shown (docs/30 §1–2). */
export const repairDeviceTypes = (session: Session) => usedDeviceSettings(session.business!.settings).deviceTypes.filter((t) => !t.hidden).map((t) => ({ key: t.key, label: t.label, icon: t.icon }));

