import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { sql } from "drizzle-orm";
import { getControlDb, getDb, schema } from "@/lib/db/client";
import { CORE_MODULES, PERMISSION_KEYS } from "./permissions";
import { isDesktop } from "@/lib/runtime";
import { keepWhenReadOnly, planModules, subscriptionState, type SubInfo } from "@/lib/platform/subscription";
import { resolveStart, type HomeScreen, type PosUiMode } from "./landing-screens";

export class ForbiddenError extends Error {
  constructor(public permission: string) { super(`FORBIDDEN: ${permission}`); }
}
export class UnauthenticatedError extends Error {}
/** Refused only because the business's plan is read-only (docs/19 §6) — shown as such, not as a missing permission. */
export class ReadOnlyError extends ForbiddenError {}
export const READ_ONLY_MESSAGE = "Your plan has ended — the account is read-only (view, print, export). Renew to enter new records.";

export type Session = {
  user: typeof schema.users.$inferSelect;
  business: typeof schema.businesses.$inferSelect | null;
  permissions: Set<string>;
  denied: Set<string>;
  locationIds: number[];
  /** Start screen and POS screen: the user's own, else their roles' (lib/auth/landing-screens.ts resolveStart). */
  start: { homeScreen: HomeScreen; posUiMode: PosUiMode | null };
  /** The business's plan standing (docs/19): read-only and plan limits are already applied to the fields above. */
  sub?: SubInfo;
};

export async function supabaseServer() {
  const cookieStore = await cookies();
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (list) => { try { list.forEach(({ name, value, options }) => cookieStore.set(name, value, options)); } catch { /* RSC render: read-only */ } },
    },
  });
}

/**
 * Resolve the app user + effective permissions once per request (modules/permissions-roles.md §Effective check).
 * One round trip: user + business + roles + role permissions + overrides + locations come back as JSON columns.
 */
/**
 * Sessions built by getSession(). Exports of "use server" files are callable from the browser, so a helper that takes
 * `session` as an argument must not trust a caller-supplied object — see assertServerSession.
 */
const issued = new WeakSet<Session>();

/** Throw unless `session` came from getSession() in this process (a forged object sent from the browser never does). */
export function assertServerSession(session: Session): void {
  if (!session || typeof session !== "object" || !issued.has(session)) throw new UnauthenticatedError();
}

/**
 * The signed-in login's id: the Supabase Auth user online, the desktop's signed session cookie in the desktop app.
 * Cached per request — the database routing (lib/db/tenant.ts) and getSession both ask.
 */
export const currentAuthUserId = cache(async (): Promise<string | null> => {
  if (isDesktop()) {
    const { readSessionToken, SESSION_COOKIE } = await import("@/lib/desktop/local-auth");
    return readSessionToken((await cookies()).get(SESSION_COOKIE)?.value);
  }
  const sb = await supabaseServer();
  const { data: { user } } = await sb.auth.getUser();
  return user?.id ?? null;
});

export const getSession = cache(async (): Promise<Session | null> => {
  const authUserId = await currentAuthUserId();
  if (!authUserId) return null;
  const authUser = { id: authUserId };
  const db = await getDb();
  const rows = await db.execute<{ user: Session["user"]; business: Session["business"]; roles: Array<{ roleId: number; isSystem: boolean; homeScreen: string | null; posUiMode: string | null }>; perms: string[]; overrides: Array<{ key: string; effect: string }>; locs: number[];
    sub: { status: string; period_end: string | null } | null; plan: { name: string; grace_days: number; features: SubInfo["features"] } | null }>(sql`
    select row_to_json(u.*) as "user",
           (select row_to_json(b.*) from businesses b where b.id = u.business_id) as business,
           coalesce((select json_agg(json_build_object('roleId', r.id, 'isSystem', r.is_system, 'homeScreen', r.home_screen, 'posUiMode', r.pos_ui_mode) order by r.id) from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id), '[]') as roles,
           coalesce((select json_agg(distinct rp.permission_key) from user_roles ur join role_permissions rp on rp.role_id = ur.role_id where ur.user_id = u.id), '[]') as perms,
           coalesce((select json_agg(json_build_object('key', o.permission_key, 'effect', o.effect)) from user_permission_overrides o where o.user_id = u.id), '[]') as overrides,
           coalesce((select json_agg(ul.location_id) from user_locations ul where ul.user_id = u.id), '[]') as locs,
           (select json_build_object('status', s.status, 'period_end', s.period_end) from subscriptions s where s.business_id = u.business_id) as sub,
           (select json_build_object('name', p.name, 'grace_days', p.grace_days, 'features', p.features) from subscriptions s join plans p on p.id = s.plan_id where s.business_id = u.business_id) as plan
    from users u where u.auth_user_id = ${authUser.id} and u.deleted_at is null limit 1`);
  const r = rows[0];
  if (!r) return null;
  const user = camel(r.user as unknown as Record<string, unknown>) as Session["user"];
  if (!user.isActive || !user.allowLogin) return null;
  const business = r.business ? (camel(r.business as unknown as Record<string, unknown>) as Session["business"]) : null;
  // on a business's own subdomain (docs/20 §3) only that business's logins count as signed in
  if (!isDesktop()) {
    const host = await (await import("@/lib/db/tenant")).businessForHost();
    if (host && host.id !== business?.id) return null;
  }
  const isAdmin = user.isSuperAdmin || r.roles.some((x) => x.isSystem);
  let perms = new Set<string>(isAdmin ? PERMISSION_KEYS : r.perms);
  const denied = new Set<string>();
  r.overrides.forEach((o) => (o.effect === "deny" ? denied.add(o.key) : perms.add(o.key)));
  // the plan (docs/19 §6): modules it doesn't include are off; an expired / suspended plan leaves only looking
  // plans and subscriptions live in the control database: a business with its own database reads them there (docs/20)
  let subRow = r.sub, planRow = r.plan;
  if (!isDesktop() && business && (await (await import("@/lib/db/tenant")).currentTenant())) {
    const [x] = await (await getControlDb()).execute<{ sub: typeof r.sub; plan: typeof r.plan }>(sql`
      select json_build_object('status', s.status, 'period_end', s.period_end) as sub, json_build_object('name', p.name, 'grace_days', p.grace_days, 'features', p.features) as plan
      from subscriptions s join plans p on p.id = s.plan_id where s.business_id = ${business.id}`);
    subRow = x?.sub ?? null; planRow = x?.plan ?? null;
  }
  // the desktop app: its licence decides (docs/19 §6); the website: the subscription
  const sub = (isDesktop() ? await (await import("@/lib/desktop/licence-state")).desktopLicenceSub() : null)
    ?? subscriptionState(subRow ? { status: subRow.status, periodEnd: subRow.period_end } : null, planRow ? { name: planRow.name, graceDays: planRow.grace_days, features: planRow.features ?? {} } : null);
  if (business) business.enabledModules = planModules(business.enabledModules ?? {}, sub.features);
  if (sub.readOnly) perms = new Set([...perms].filter(keepWhenReadOnly));
  const session: Session = { user, business, permissions: perms, denied, locationIds: r.locs.map(Number), start: resolveStart(user, r.roles), sub };
  issued.add(session);
  return session;
});

/** row_to_json gives snake_case columns; the rest of the app expects Drizzle's camelCase rows. */
function camel(row: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())] = v;
  return out;
}

export function can(session: Session, key: string, ctx?: { locationId?: number }): boolean {
  if (session.denied.has(key)) return false;
  const mod = key.split(".")[0]!;
  if (!CORE_MODULES.has(mod) && !session.business?.enabledModules?.[mod]) return false;
  if (ctx?.locationId !== undefined && !session.permissions.has("location.access_all") && !session.locationIds.includes(ctx.locationId)) return false;
  return session.permissions.has(key);
}

/** "First Last" of the signed-in user, for logs and kitchen events. */
export const actorName = (session: Session) => `${session.user.firstName} ${session.user.lastName ?? ""}`.trim();

export async function requireSession(): Promise<Session> {
  const s = await getSession();
  if (!s) throw new UnauthenticatedError();
  return s;
}

/** Every server action / route: parse → requirePermission → service (docs/05). */
export async function requirePermission(key: string, ctx?: { locationId?: number }): Promise<Session> {
  const s = await requireSession();
  if (!can(s, key, ctx)) throw s.sub?.readOnly && !keepWhenReadOnly(key) ? new ReadOnlyError(key) : new ForbiddenError(key);
  return s;
}

/** Super admin area (docs/19 §9): platform users only; never through a business's roles. */
export async function requireSuperAdmin(): Promise<Session> {
  const s = await requireSession();
  if (!s.user.isSuperAdmin) throw new ForbiddenError("super admin");
  return s;
}
