import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { requestCache } from "@/lib/request-cache";
import { cookies, headers } from "next/headers";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { getControlDb } from "./client";
import * as s from "./schema";
import { open } from "./secret-box";
import { SCHEMA_VERSION } from "./migrate";
import { sign, verify } from "@/lib/auth/signing";
import { maybeOwnDomain, RESERVED_SUBDOMAINS } from "@/lib/platform/address";

/**
 * Which business's database a request works on (docs/20 §2), in this order:
 *   1. an explicit scope — withBusiness() (cron loops, public links that carry their business);
 *   2. the host — <subdomain>.<APP_BASE_DOMAIN>, or the business's own domain (docs/45);
 *   3. the signed-in login, through the control database's directory;
 *   4. the signed business hint cookie `bo_b` (KDS / queue screens opened from a shared link, see proxy.ts) — after the
 *      login, so a hint left by another business's screen link never routes a staff member away from their own business.
 * Nothing found, or no `tenant_databases` row → the control database (super admins, businesses not moved yet).
 * The desktop app has one database and never comes here (client.ts).
 */
export type Tenant = { businessId: number; kind: "cloud" | "offline"; url: string | null; status: string; schemaVersion: number };

const scope = new AsyncLocalStorage<{ businessId: number | null; moving?: boolean }>();
/** Run `fn` against one business's database (null = the control database), whatever the request would pick. */
export const withBusiness = <T>(businessId: number | null, fn: () => Promise<T>, opts: { moving?: boolean } = {}) => scope.run({ businessId, ...opts }, fn);
// `moving`: also while the business is closed for its move to a shop PC (docs/40) — its PCs' sync and the move itself

/** A business's own database, and whether it is moving to its shop PC (docs/40). One lookup per request. */
const standingOf = requestCache(async (businessId: number): Promise<{ row: typeof s.tenantDatabases.$inferSelect | null; moving: "closing" | "returning" | null }> => {
  const db = await getControlDb();
  const [r] = await db.select({ row: s.tenantDatabases, move: s.offlineMoves.state }).from(s.businesses)
    .leftJoin(s.tenantDatabases, eq(s.tenantDatabases.businessId, s.businesses.id))
    .leftJoin(s.offlineMoves, and(eq(s.offlineMoves.businessId, s.businesses.id), inArray(s.offlineMoves.state, ["closing", "returning"])))
    .where(eq(s.businesses.id, businessId));
  return { row: r?.row ?? null, moving: (r?.move as "closing" | "returning" | null | undefined) ?? null };
});

/** A tenant row by business id; null = the business lives in the control database. One lookup per request. */
export const tenantById = requestCache(async (businessId: number): Promise<Tenant | null> => {
  const { row: t } = await standingOf(businessId);
  if (!t) return null;
  const sealed = t.urlSealed;
  let url: string | null = null;
  if (sealed) {
    try { url = await open(sealed); } catch (e) {
      // DB_CRED_KEY missing, or not the key this address was saved with (a new server, a regenerated key)
      console.error(`[tenant] can't open the database address of business ${businessId}: ${e instanceof Error && e.message ? e.message : "decryption failed"} — DB_CRED_KEY must be the key it was saved with`);
      throw new TenantUnavailableError("failed", businessId);
    }
  }
  return { businessId, kind: t.kind as Tenant["kind"], url, status: t.status, schemaVersion: t.schemaVersion };
});

/** `rahmanstores` of rahmanstores.quikpair.com (APP_BASE_DOMAIN=quikpair.com); null on the shared address. */
export function subdomainOf(host: string | null | undefined): string | null {
  const base = process.env.APP_BASE_DOMAIN?.toLowerCase();
  const h = host?.toLowerCase().split(":")[0];
  if (!base || !h || !h.endsWith(`.${base}`)) return null;
  const sub = h.slice(0, -(base.length + 1));
  return sub && !sub.includes(".") && !RESERVED_SUBDOMAINS.has(sub) ? sub : null;
}

/** The business a subdomain or its own domain opens — null when the host is the shared address or unknown. */
export const businessForHost = requestCache(async (): Promise<{ id: number; name: string; logoUrl: string | null } | null> => {
  let host: string | null = null;
  try { host = (await headers()).get("host"); } catch { return null; } // outside a request
  const sub = subdomainOf(host);
  const own = sub || process.env.APP_RUNTIME === "desktop" ? null : maybeOwnDomain(host, { baseDomain: process.env.APP_BASE_DOMAIN, appUrl: process.env.APP_URL });
  if (!sub && !own) return null;
  const db = await getControlDb();
  const cols = { id: s.businesses.id, name: s.businesses.name, logoUrl: s.businesses.logoUrl };
  const [b] = sub
    ? await db.select(cols).from(s.businesses).where(eq(s.businesses.subdomain, sub))
    : await db.select(cols).from(s.businesses).innerJoin(s.businessAddresses, eq(s.businessAddresses.businessId, s.businesses.id)).where(and(eq(s.businessAddresses.host, own!), eq(s.businessAddresses.kind, "domain")));
  return b ?? null;
});

// The business hint carried by shared screen links: `b=<id>.<sig>` → cookie bo_b (proxy.ts). Signed, so it can't be
// pointed at another business; it only says which database to open — the screen's own PIN / key still decides access.
export const HINT_COOKIE = "bo_b";
export async function businessHint(businessId: number) { return `${businessId}.${(await sign("tenant-hint", String(businessId))).slice(0, 24)}`; }
export async function readHint(value: string | null | undefined): Promise<number | null> {
  const [id, sig] = (value ?? "").split(".");
  if (!id || !sig || !/^\d+$/.test(id)) return null;
  const full = await sign("tenant-hint", id);
  return (await verify("tenant-hint-cmp", full.slice(0, 24), await sign("tenant-hint-cmp", sig))) ? Number(id) : null;
}

/** The business this request belongs to, by host, login or hint (see above). Cached per request. */
export const requestBusinessId = requestCache(async (): Promise<number | null> => {
  const host = await businessForHost();
  if (host) return host.id;
  const { currentAuthUserId, impersonation } = await import("@/lib/auth/session");
  let authId: string | null;
  try { authId = await currentAuthUserId(); } catch { return null; } // outside a request
  if (authId) {
    const db = await getControlDb();
    const [d] = await db.select({ businessId: s.loginDirectory.businessId }).from(s.loginDirectory).where(eq(s.loginDirectory.authUserId, authId));
    if (d) return d.businessId;
  }
  try {
    // "Log in as" goes by the user being looked at, never by a screen link this browser opened earlier
    return (await impersonation()) ? null : await readHint((await cookies()).get(HINT_COOKIE)?.value);
  } catch { return null; }
});

/** The tenant for this call: the explicit scope first, else the request's. null = control database. */
export async function currentTenant(): Promise<Tenant | null> {
  const scoped = scope.getStore();
  const bid = scoped ? scoped.businessId : await requestBusinessId();
  return bid == null ? null : tenantById(bid);
}

/** Why this call's business can't be opened on the website now, or null. `tenant`: as currentTenant() gave it. */
export async function unavailableNow(tenant: Tenant | null): Promise<TenantUnavailableError | null> {
  const scoped = scope.getStore();
  const bid = scoped ? scoped.businessId : await requestBusinessId();
  const move = bid != null && !scoped?.moving ? (await standingOf(bid)).moving : null;
  if (bid != null && move) return new TenantUnavailableError(move === "closing" ? "moving" : "returning", bid);
  return tenant ? tenantReady(tenant) : null;
}

export class TenantUnavailableError extends Error {
  constructor(public reason: "offline_only" | "moving" | "returning" | "setting_up" | "updating" | "failed" | "disabled", public businessId: number) { super(`business ${businessId}: ${reason}`); }
}

/** A tenant whose database can be used now — or why not (shown by the app layout as a friendly screen). */
export function tenantReady(t: Tenant): TenantUnavailableError | null {
  if (t.kind === "offline") return new TenantUnavailableError("offline_only", t.businessId);
  if (t.status === "provisioning") return new TenantUnavailableError("setting_up", t.businessId);
  if (t.status === "failed") return new TenantUnavailableError("failed", t.businessId);
  if (t.status === "needs_attention" || t.schemaVersion < SCHEMA_VERSION) return new TenantUnavailableError("updating", t.businessId);
  return null;
}

/**
 * Prefix for values that must not collide between businesses with their own databases (every database numbers its
 * stations / locations from 1): `<businessId>:` for those, "" for businesses in the control database — whose tokens
 * (KDS PIN cookies, live topics) therefore stay exactly as they were.
 */
export async function tenantScopeKey(): Promise<string> {
  if (process.env.APP_RUNTIME === "desktop") return "";
  const t = await currentTenant().catch(() => null);
  return t ? `${t.businessId}:` : "";
}

/** `b=<hint>` for a screen link (KDS / queue) of this business — "" when it has no database of its own. */
export async function screenLinkHint(businessId: number): Promise<string> {
  if (process.env.APP_RUNTIME === "desktop") return "";
  return (await tenantById(businessId)) ? `b=${await businessHint(businessId)}` : "";
}

/**
 * Public links (shared invoice /i/…, statement /s/…) start with their business — `<businessId>-<ulid>` — so the page
 * opens the right database without a login (docs/20 §2). Older links have no prefix and live in the control database.
 */
export const publicToken = (businessId: number, id: string) => `${businessId}-${id}`;
/**
 * The number a NEW customer link starts with: the business's own, except on a shop PC that syncs, which numbers its
 * rows itself (its business is usually 1) — there the website's number, learned from sync (lib/sync/link-business.ts).
 * `q`: the transaction or database the token is saved with.
 */
export async function linkBusiness(q: { execute: (query: SQL) => PromiseLike<unknown> }, businessId: number): Promise<number> {
  if (process.env.APP_RUNTIME !== "desktop") return businessId;
  const rows = (await q.execute(sql`select value as v from sync_meta where key = 'web_business'`)) as unknown as Array<{ v: string }>;
  const n = rows[0] ? Number(JSON.parse(rows[0].v)) : NaN;
  return Number.isInteger(n) && n > 0 ? n : businessId;
}
export const businessOfPublicToken = (token: string): number | null => { const m = /^(\d+)-/.exec(token); return m ? Number(m[1]) : null; };
/** A stored token as a link carries it: `<businessId>-…`. Older rows were saved without the prefix (a link without it
 * opens the control database only, so it never reaches a business with its own database). */
export const linkToken = (businessId: number, token: string) => (/^\d+-/.test(token) ? token : publicToken(businessId, token));
/** A link's token split for the lookup: the row holds either the whole token or, if saved before prefixes, the rest. */
export const tokenParts = (token: string): { businessId: number | null; rest: string } => { const bid = businessOfPublicToken(token); return { businessId: bid, rest: bid == null ? token : token.slice(String(bid).length + 1) }; };
export const PUBLIC_TOKEN_RE = /^(\d+-)?[0-9a-z]{20,32}$/i;
