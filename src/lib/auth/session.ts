import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { forgetRequestCache, requestCache } from "@/lib/request-cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createServerClient } from "@supabase/ssr";
import { and, eq, isNull, sql } from "drizzle-orm";
import { getControlDb, getDb, schema } from "@/lib/db/client";
import { CORE_MODULES, PERMISSION_KEYS } from "./permissions";
import { moduleOfPermission, type ModuleOverrides } from "@/lib/modules/registry";
import { sign, verify } from "./signing";
import { resolveEditDays } from "@/lib/sale-rules";
import { isDesktop } from "@/lib/runtime";
import { setDisplayTimeZone, setDisplayCurrency } from "@/lib/format";
import { keepWhenReadOnly, planModules, subscriptionState, type SubInfo } from "@/lib/platform/subscription";
import { resolveStart, type HomeScreen, type PosUiMode } from "./landing-screens";
import { logPlatform } from "@/lib/db/log";
import { signedInAt, signedOutSince } from "./signin-time";
import { REFUSED } from "@/lib/refusal";

export class ForbiddenError extends Error {
  /** what the error screen can tell them apart by (lib/refusal.ts) */
  digest: string = REFUSED.permission;
  constructor(public permission: string) { super(`FORBIDDEN: ${permission}`); }
}
export class UnauthenticatedError extends Error {}
/** Refused only because the business's plan is read-only (docs/19 §6) — shown as such, not as a missing permission. */
export class ReadOnlyError extends ForbiddenError { digest = REFUSED.readOnly; }
export const READ_ONLY_MESSAGE = "Your plan has ended — the account is read-only (view, print, export). Renew to enter new records.";

export type Session = {
  /** found by its sign-in, so `authUserId` is always set here (people without a sign-in never get a session, docs/32 §1) */
  user: typeof schema.users.$inferSelect & { authUserId: string };
  business: typeof schema.businesses.$inferSelect | null;
  permissions: Set<string>;
  denied: Set<string>;
  locationIds: number[];
  /** every branch of the business is ticked on this user (lib/auth/locations.ts allLocations) */
  everyLocation?: boolean;
  /** Start screen and POS screen: the user's own, else their roles' (lib/auth/landing-screens.ts resolveStart). */
  start: { homeScreen: HomeScreen; posUiMode: PosUiMode | null };
  /** Days they may edit / delete bills and correct payments (lib/sale-rules.ts resolveEditDays); read it with editDaysOf(). */
  editDays?: number;
  /** The business's plan standing (docs/19): read-only and plan limits are already applied to the fields above. */
  sub?: SubInfo;
  /** Set while a super admin is signed in as this user ("Log in as", Super admin › business › Users). */
  impersonatedBy?: { authUserId: string; until: Date };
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
 * An AI assistant's request (docs/26): `/mcp` checked the bearer token and runs the tool inside `withPrincipal`, so the
 * whole request acts as that connection's login — no cookie, no "Log in as". Everything downstream (getSession, the
 * permission checks, which business database to open) is the same code a browser request goes through.
 */
export type Principal = { authUserId: string; via: "mcp"; connectionId: number };
const principalStore = new AsyncLocalStorage<Principal>();
export const withPrincipal = <T>(p: Principal, fn: () => Promise<T>) => principalStore.run(p, fn);
export const currentPrincipal = (): Principal | null => principalStore.getStore() ?? null;

/** The login that actually signed in: the Supabase Auth user online, the desktop's signed session cookie in the app. */
export const realAuthUserId = requestCache(async (): Promise<string | null> => {
  const principal = currentPrincipal();
  if (principal) return isDesktop() ? null : principal.authUserId;
  if (isDesktop()) {
    const { readSessionToken, SESSION_COOKIE } = await import("@/lib/desktop/local-auth");
    return readSessionToken((await cookies()).get(SESSION_COOKIE)?.value);
  }
  const sb = await supabaseServer();
  const { data: { user } } = await sb.auth.getUser();
  return user?.id ?? null;
});

/**
 * When this browser's sign-in happened (ms), from the token `getUser()` just checked: the earliest `amr` timestamp —
 * which a token refresh keeps — else `iat`. Compared with `users.signed_out_at` ("Sign out everywhere"). Website only:
 * null on the desktop, for an AI assistant (its own connection decides) or without a sign-in.
 */
export const realSignedInAt = requestCache(async (): Promise<number | null> => {
  if (isDesktop() || currentPrincipal() || !(await realAuthUserId())) return null;
  const { data: { session } } = await (await supabaseServer()).auth.getSession();
  return session?.access_token ? signedInAt(session.access_token) : null;
});

/**
 * "Log in as" (Super admin › business › Users): a signed, short-lived cookie naming the business user a super admin is
 * acting as. It counts only for the super admin who started it, while that login is still a super admin, and only until
 * it expires — checked on every request. Website only; ended by "Back to Super admin" or signing out.
 */
export const IMPERSONATE_COOKIE = "bo_imp";
export const IMPERSONATE_MINUTES = 60;
type Impersonation = { realAuthUserId: string; targetAuthUserId: string; until: Date };

export async function impersonationToken(targetAuthUserId: string, realId: string): Promise<{ value: string; until: Date }> {
  const until = new Date(Date.now() + IMPERSONATE_MINUTES * 60_000);
  const body = `${targetAuthUserId}.${realId}.${until.getTime()}`;
  return { value: `${body}.${await sign("impersonate", body)}`, until };
}

export const impersonation = requestCache(async (): Promise<Impersonation | null> => {
  if (isDesktop() || currentPrincipal()) return null;
  const raw = (await cookies()).get(IMPERSONATE_COOKIE)?.value;
  if (!raw) return null;
  const [target, real, exp, sig] = raw.split(".");
  if (!target || !real || !exp || !(await verify("impersonate", `${target}.${real}.${exp}`, sig))) return null;
  const until = new Date(Number(exp));
  if (!(until.getTime() > Date.now()) || real !== (await realAuthUserId())) return null;
  const [admin] = await (await getControlDb()).select({ id: schema.users.id }).from(schema.users)
    .where(and(eq(schema.users.authUserId, real), eq(schema.users.isSuperAdmin, true), eq(schema.users.isActive, true), isNull(schema.users.deletedAt)));
  return admin ? { realAuthUserId: real, targetAuthUserId: target, until } : null;
});

/** Drop the "Log in as" cookie in this browser (sign out, a new sign-in). */
export async function clearImpersonation() {
  try { (await cookies()).delete(IMPERSONATE_COOKIE); } catch { /* RSC render: read-only */ }
  forgetRequestCache();
}

/** "Back to Super admin": end "Log in as", logged against the business looked at. Returns where to go next. */
export async function endImpersonation(businessId: number | null): Promise<string> {
  const imp = await impersonation();
  await clearImpersonation();
  const b = businessId != null && Number.isInteger(businessId) && businessId > 0 ? businessId : null;
  if (imp && b) {
    const db = await getControlDb();
    const [admin] = await db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.authUserId, imp.realAuthUserId), eq(schema.users.isSuperAdmin, true)));
    if (admin) await logPlatform(db, { businessId: b, userId: admin.id, entity: "user", entityId: 0, action: "impersonate_end", changes: { authUserId: imp.targetAuthUserId } });
  }
  return b ? `/admin/businesses/${b}` : "/admin/businesses";
}

/**
 * The login this request acts as: the impersonated user while a super admin uses "Log in as", else the real login.
 * Cached per request — the database routing (lib/db/tenant.ts) and getSession both ask.
 */
export const currentAuthUserId = requestCache(async (): Promise<string | null> => (await impersonation())?.targetAuthUserId ?? realAuthUserId());

export const getSession = requestCache(async (): Promise<Session | null> => {
  const authUserId = await currentAuthUserId();
  if (!authUserId) return null;
  const authUser = { id: authUserId };
  // the desktop app: its licence decides the plan (docs/19 §6). Read first: a new licence can carry new company
  // details (docs/39 §12.6) that are applied as it is read, and this request should already show them.
  const desktopSub = isDesktop() ? await (await import("@/lib/desktop/licence-state")).desktopLicenceSub() : null;
  const db = await getDb();
  const rows = await db.execute<{ user: Session["user"]; business: Session["business"]; roles: Array<{ roleId: number; isSystem: boolean; homeScreen: string | null; posUiMode: string | null; editDays: number | null }>; perms: string[]; overrides: Array<{ key: string; effect: string }>; locs: number[]; every_loc: boolean;
    move: string | null; sub: { status: string; period_end: string | null; module_overrides: ModuleOverrides | null } | null; plan: { name: string; grace_days: number; features: SubInfo["features"] } | null }>(sql`
    select row_to_json(u.*) as "user",
           (select row_to_json(b.*) from businesses b where b.id = u.business_id) as business,
           coalesce((select json_agg(json_build_object('roleId', r.id, 'isSystem', r.is_system, 'homeScreen', r.home_screen, 'posUiMode', r.pos_ui_mode, 'editDays', r.edit_days) order by r.id) from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id), '[]') as roles,
           coalesce((select json_agg(distinct rp.permission_key) from user_roles ur join role_permissions rp on rp.role_id = ur.role_id where ur.user_id = u.id), '[]') as perms,
           coalesce((select json_agg(json_build_object('key', o.permission_key, 'effect', o.effect)) from user_permission_overrides o where o.user_id = u.id), '[]') as overrides,
           coalesce((select json_agg(ul.location_id) from user_locations ul where ul.user_id = u.id), '[]') as locs,
           (exists (select 1 from locations l where l.business_id = u.business_id and l.deleted_at is null)
             and not exists (select 1 from locations l where l.business_id = u.business_id and l.deleted_at is null and not exists (select 1 from user_locations ul where ul.user_id = u.id and ul.location_id = l.id))) as every_loc,
           (select m.state from offline_moves m where m.business_id = u.business_id and m.state in ('closing', 'finished', 'returning') order by m.id desc limit 1) as move,
           (select json_build_object('status', s.status, 'period_end', s.period_end, 'module_overrides', s.module_overrides) from subscriptions s where s.business_id = u.business_id) as sub,
           (select json_build_object('name', p.name, 'grace_days', p.grace_days, 'features', p.features) from subscriptions s join plans p on p.id = s.plan_id where s.business_id = u.business_id) as plan
    from users u where u.auth_user_id = ${authUser.id} and u.deleted_at is null limit 1`);
  const r = rows[0];
  if (!r) return null;
  const user = camel(r.user as unknown as Record<string, unknown>) as Session["user"];
  const imp = await impersonation();
  // "Log in as" works even for a user who may not sign in themselves (a super admin looking at their screens)
  if (!user.isActive || (!user.allowLogin && !imp)) return null;
  // "Sign out everywhere": a browser signed in before it must sign in again ("Log in as" is the super admin's own sign-in)
  // (the token is read only for a user who was signed out — every other request skips it)
  if (!imp && user.signedOutAt && signedOutSince(user.signedOutAt, await realSignedInAt())) return null;
  // an AI assistant acts only as a business user — never as a super admin (docs/26)
  if (currentPrincipal() && (user.isSuperAdmin || !user.businessId)) return null;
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
  let subRow = r.sub, planRow = r.plan, businessOn = business?.isActive ?? true;
  if (!isDesktop() && business && (await (await import("@/lib/db/tenant")).currentTenant())) {
    const [x] = await (await getControlDb()).execute<{ sub: typeof r.sub; plan: typeof r.plan; on: boolean | null }>(sql`
      select (select json_build_object('status', s.status, 'period_end', s.period_end, 'module_overrides', s.module_overrides) from subscriptions s where s.business_id = ${business.id}) as sub,
             (select json_build_object('name', p.name, 'grace_days', p.grace_days, 'features', p.features) from subscriptions s join plans p on p.id = s.plan_id where s.business_id = ${business.id}) as plan,
             (select b.is_active from businesses b where b.id = ${business.id}) as "on"`);
    subRow = x?.sub ?? null; planRow = x?.plan ?? null; businessOn = x?.on ?? true;
  }
  // moving, or moved, to its shop PC (docs/40): a business in the shared database is found through its user, not through
  // the directory, so it is turned away here — also for "Log in as", but never a super admin who happens to belong to it
  // (they must still reach Super admin to finish or cancel; the database refuses changes to that business anyway)
  if (!isDesktop() && business && r.move && (imp || !user.isSuperAdmin)) {
    const { TenantUnavailableError } = await import("@/lib/db/tenant");
    throw new TenantUnavailableError(r.move === "closing" ? "moving" : r.move === "returning" ? "returning" : "offline_only", business.id);
  }
  // turned off in Super admin (the switch lives on the control database): nobody of it signs in — except "Log in as"
  if (!isDesktop() && business && !businessOn && !imp) {
    const { TenantUnavailableError } = await import("@/lib/db/tenant");
    throw new TenantUnavailableError("disabled", business.id);
  }
  // the desktop app: its licence decides (docs/19 §6); the website: the subscription
  const sub = desktopSub
    ?? subscriptionState(subRow ? { status: subRow.status, periodEnd: subRow.period_end, moduleOverrides: subRow.module_overrides } : null, planRow ? { name: planRow.name, graceDays: planRow.grace_days, features: planRow.features ?? {} } : null);
  if (business) business.enabledModules = planModules(business.enabledModules ?? {}, sub.features);
  if (sub.readOnly) perms = new Set([...perms].filter(keepWhenReadOnly));
  const session: Session = { user, business, permissions: perms, denied, locationIds: r.locs.map(Number), everyLocation: r.every_loc, start: resolveStart(user, r.roles), editDays: resolveEditDays(isAdmin, r.roles, business?.transactionEditDays), sub,
    ...(imp ? { impersonatedBy: { authUserId: imp.realAuthUserId, until: imp.until } } : {}) };
  issued.add(session);
  // every date this request prints uses the business's time zone (lib/format.ts)
  setDisplayTimeZone(business?.timeZone);
  // …and every amount its currency symbol, side and digit grouping
  setDisplayCurrency(business);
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
  const mod = moduleOfPermission(key);
  const on = session.business?.enabledModules;
  // paying online serves the QR menu too (docs/41 §10), so its two keys open with either module
  if (!CORE_MODULES.has(mod) && !on?.[mod] && !((key === "ecommerce.payments" || key === "ecommerce.refund") && on?.qr_menu)) return false;
  if (ctx?.locationId !== undefined && !session.permissions.has("location.access_all") && !session.locationIds.includes(ctx.locationId)) return false;
  return session.permissions.has(key);
}

/** Settle a contact's dues: customers (Receive) need payment.pay_contact_due; paying a supplier also needs payment.pay_supplier. */
export const canPayDues = (session: Session, direction: "in" | "out") =>
  can(session, "payment.pay_contact_due") && (direction === "in" || can(session, "payment.pay_supplier"));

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
  // still "logged in as" a business user in this browser (back button, another tab, a bookmark): end that first.
  // The Super admin layout does the same, but a page's data call can run before the layout's redirect wins.
  if (await impersonation()) redirect("/admin/impersonate/stop");
  const s = await requireSession();
  if (!s.user.isSuperAdmin) throw new ForbiddenError("super admin");
  return s;
}
