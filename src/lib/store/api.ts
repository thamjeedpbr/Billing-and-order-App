import "server-only";
import { eq, sql } from "drizzle-orm";
import { getControlDb, getDb, schema as s } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { isDesktop } from "@/lib/runtime";
import { allow } from "@/lib/rate-limit";
import { sha256Hex } from "@/lib/mcp/tokens";
import { planModules, subscriptionState } from "@/lib/platform/subscription";
import { looksLikeStoreKey, originAllowed, storeSettings, type StoreSettings } from "./rules";

/**
 * docs/27 §5 — the Store API's request pipeline, shared by every `/api/store/v1/*` route:
 *   OPTIONS → preflight · rate limit per IP · `X-Store-Key` → key (control database, by hash) · the browser's `Origin`
 *   on the key's list · rate limit per key · the business: switched on, plan current, module `ecommerce` on, store
 *   live (test keys skip that) · run the handler inside that business's database · JSON with CORS headers.
 * Errors are `{ error: { code, message, field? } }` with a stable code; refused / failed calls are recorded for the
 * API keys screen (never bodies).
 */

export const API_HEADERS = ["X-Store-Key", "Authorization", "Content-Type", "Idempotency-Key"] as const;
const METHODS = "GET, POST, PATCH, DELETE, OPTIONS";

export class StoreApiError extends Error {
  constructor(public status: number, public code: string, message: string, public field?: string, public key?: StoreKey) { super(message); }
}

export type StoreKey = typeof s.storeApiKeys.$inferSelect;
export type StoreCtx = {
  key: StoreKey;
  mode: "test" | "live";
  businessId: number;
  business: { name: string; logoUrl: string | null; countryId: number | null; currencyCode: string; currencySymbol: string; currencyPlacement: string; currencyPrecision: number; quantityPrecision: number; timeZone: string };
  settings: StoreSettings;
  /** absolute base of this API's host, for image links */
  base: string;
  url: URL;
};

/** The public address the API is reached on (APP_URL when set, else the request's own origin). */
export const publicBase = (req: Request) => (process.env.APP_URL ?? "").replace(/\/+$/, "") || new URL(req.url).origin;

export const ipOf = (req: Request) => req.headers.get("cf-connecting-ip") ?? req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";

/** CORS headers for an answer to a browser on `origin` (none when the call isn't from a browser). */
function corsHeaders(origin: string | null): Record<string, string> {
  return origin ? { "access-control-allow-origin": origin, vary: "Origin" } : {};
}

/**
 * Preflight: the browser asks before it sends `X-Store-Key`, and a preflight carries no key — so it can't be checked
 * against a key's list here. It is answered for any origin; the real call is then refused (403 ORIGIN_NOT_ALLOWED,
 * before anything runs) unless its Origin is on the key's list.
 */
export function preflight(req: Request): Response {
  if (isDesktop()) return new Response(null, { status: 404 });
  const origin = req.headers.get("origin");
  return new Response(null, { status: 204, headers: {
    ...corsHeaders(origin), "access-control-allow-methods": METHODS, "access-control-allow-headers": API_HEADERS.join(", "), "access-control-max-age": "600",
  } });
}

export function json(body: unknown, status: number, origin: string | null, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...corsHeaders(origin), ...extra } });
}

const errorBody = (e: StoreApiError) => ({ error: { code: e.code, message: e.message, ...(e.field ? { field: e.field } : {}) } });

// last-used is written at most once a minute per key and isolate (plain numbers at module scope: safe on Workers)
const lastWrite = new Map<number, { at: number; calls: number }>();

async function noteUse(key: StoreKey) {
  const w = lastWrite.get(key.id) ?? { at: 0, calls: 0 };
  w.calls += 1;
  lastWrite.set(key.id, w);
  if (Date.now() - w.at < 60_000) return;
  const calls = w.calls;
  w.at = Date.now(); w.calls = 0;
  try {
    await (await getControlDb()).update(s.storeApiKeys).set({ lastUsedAt: new Date(), callsCount: sql`${s.storeApiKeys.callsCount} + ${calls}` }).where(eq(s.storeApiKeys.id, key.id));
  } catch (e) { console.error("[store-api] last used", e); }
}

async function logError(req: Request, url: URL, key: StoreKey | null, e: StoreApiError) {
  if (e.status === 429 || !key) return; // floods and unknown keys aren't anyone's to read
  try {
    await (await getControlDb()).insert(s.storeApiErrors).values({ keyId: key.id, businessId: key.businessId, method: req.method, path: url.pathname.slice(0, 200), status: e.status, code: e.code, origin: req.headers.get("origin")?.slice(0, 200) ?? null });
  } catch (err) { console.error("[store-api] log", err); }
}

async function findKey(req: Request): Promise<StoreKey> {
  const raw = req.headers.get("x-store-key")?.trim() ?? "";
  if (!raw) throw new StoreApiError(401, "KEY_MISSING", "Send the store key in the X-Store-Key header (Online store › API keys).");
  if (!looksLikeStoreKey(raw)) throw new StoreApiError(401, "KEY_INVALID", "This is not a store key — they start with bo_pk_live_ or bo_pk_test_.");
  const [k] = await (await getControlDb()).select().from(s.storeApiKeys).where(eq(s.storeApiKeys.keyHash, await sha256Hex(raw))).limit(1);
  if (!k) throw new StoreApiError(401, "KEY_INVALID", "Unknown store key. Copy it again from Online store › API keys.");
  // logged on the key, so whoever revoked it can see the shop front still calls with it
  if (k.revokedAt) throw new StoreApiError(401, "KEY_REVOKED", "This store key was revoked. Make a new one in Online store › API keys.", undefined, k);
  return k;
}

/** The business behind a key may sell online now: switched on, plan current and including the module. */
export async function businessStanding(bid: number) {
  const [x] = await (await getControlDb()).execute<{ sub: { status: string; period_end: string | null; module_overrides: { add?: string[]; remove?: string[] } | null } | null; plan: { name: string; grace_days: number; features: Record<string, unknown> } | null; on: boolean | null }>(sql`
    select (select json_build_object('status', s.status, 'period_end', s.period_end, 'module_overrides', s.module_overrides) from subscriptions s where s.business_id = ${bid}) as sub,
           (select json_build_object('name', p.name, 'grace_days', p.grace_days, 'features', p.features) from subscriptions s join plans p on p.id = s.plan_id where s.business_id = ${bid}) as plan,
           (select b.is_active from businesses b where b.id = ${bid}) as "on"`);
  if (!x || x.on === false || x.on === null) throw new StoreApiError(403, "STORE_UNAVAILABLE", "This store is not available.");
  const sub = subscriptionState(x.sub ? { status: x.sub.status, periodEnd: x.sub.period_end, moduleOverrides: x.sub.module_overrides } : null, x.plan ? { name: x.plan.name, graceDays: x.plan.grace_days, features: x.plan.features ?? {} } : null);
  if (sub.readOnly) throw new StoreApiError(403, "STORE_UNAVAILABLE", "This store is not available right now.");
  return sub;
}

export type Handler = (ctx: StoreCtx, req: Request) => Promise<unknown>;

/** Run one Store API call. `handler` returns the JSON body (200) or throws StoreApiError. */
export async function runStoreApi(req: Request, handler: Handler): Promise<Response> {
  if (isDesktop()) return new Response("Not found", { status: 404 });
  const url = new URL(req.url);
  const origin = req.headers.get("origin");
  let key: StoreKey | null = null;
  try {
    if (!allow(`store-ip:${ipOf(req)}`, 300, 60_000)) throw new StoreApiError(429, "RATE_LIMITED", "Too many requests — slow down and try again in a minute.");
    key = await findKey(req);
    const mode = key.mode as "test" | "live";
    if (origin && !originAllowed(origin, key.allowedOrigins, mode)) {
      throw new StoreApiError(403, "ORIGIN_NOT_ALLOWED", `${origin} isn't on this key's allowed web addresses. Add it in Online store › API keys.`);
    }
    if (!allow(`store-key:${key.id}`, 1200, 60_000)) throw new StoreApiError(429, "RATE_LIMITED", "Too many requests for this store key — wait a minute.");
    const sub = await businessStanding(key.businessId);
    const k = key;
    const body = await withBusiness(k.businessId, async () => {
      let db;
      try { db = await getDb(); } catch { throw new StoreApiError(503, "STORE_UNAVAILABLE", "This store can't be reached right now — try again shortly."); }
      const [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, k.businessId));
      if (!b) throw new StoreApiError(403, "STORE_UNAVAILABLE", "This store is not available.");
      if (!planModules(b.enabledModules ?? {}, sub.features).ecommerce) throw new StoreApiError(403, "MODULE_OFF", "The online store is switched off for this business (Settings › Business › Modules).");
      const settings = storeSettings(b.settings);
      if (mode === "live" && !settings.live) throw new StoreApiError(403, "STORE_OFFLINE", "The store is switched off. Switch it on in Online store › Store settings (test keys work while it is off).");
      const ctx: StoreCtx = {
        key: k, mode, businessId: k.businessId, settings, base: publicBase(req), url,
        business: { name: b.name, logoUrl: b.logoUrl, countryId: b.countryId ?? null, currencyCode: b.currencyCode, currencySymbol: b.currencySymbol, currencyPlacement: b.currencyPlacement, currencyPrecision: b.currencyPrecision, quantityPrecision: b.quantityPrecision, timeZone: b.timeZone },
      };
      return handler(ctx, req);
    });
    await noteUse(k);
    return json(body, 200, origin, { "x-store-mode": mode });
  } catch (e) {
    const err = e instanceof StoreApiError ? e : null;
    if (!err) console.error("[store-api]", e);
    const out = err ?? new StoreApiError(500, "INTERNAL", "Something went wrong. Try again.");
    await logError(req, url, key ?? err?.key ?? null, out);
    // the error is readable by the page (CORS) so a developer sees why — it carries nothing of the store's
    return json(errorBody(out), out.status, origin, out.status === 429 ? { "retry-after": "60" } : {});
  }
}

// ── Parameters ─────────────────────────────────────────────────────────────────────────────────────────────────────

export function intParam(url: URL, name: string, opts: { min?: number; max?: number; def?: number } = {}): number | undefined {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === "") return opts.def;
  const n = Number(raw);
  if (!Number.isInteger(n) || (opts.min !== undefined && n < opts.min) || (opts.max !== undefined && n > opts.max)) {
    throw new StoreApiError(400, "BAD_PARAMETER", `${name} must be a whole number${opts.min !== undefined ? ` from ${opts.min}` : ""}${opts.max !== undefined ? ` to ${opts.max}` : ""}`, name);
  }
  return n;
}

export function enumParam<T extends string>(url: URL, name: string, values: readonly T[], def: T): T {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === "") return def;
  if (!(values as readonly string[]).includes(raw)) throw new StoreApiError(400, "BAD_PARAMETER", `${name} must be one of: ${values.join(", ")}`, name);
  return raw as T;
}

// ── Request bodies ─────────────────────────────────────────────────────────────────────────────────────────────────

const MAX_BODY = 16 * 1024;

/** The JSON object a POST / PATCH sends (at most 16 KB). Anything else is a 400 BAD_BODY. */
export async function readBody(req: Request): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/i.test(req.headers.get("content-type") ?? "")) throw new StoreApiError(400, "BAD_BODY", "Send a JSON body with Content-Type: application/json.");
  const text = await req.text();
  if (text.length > MAX_BODY) throw new StoreApiError(400, "BAD_BODY", "The body is too large (16 KB at most).");
  let v: unknown;
  try { v = JSON.parse(text || "{}"); } catch { throw new StoreApiError(400, "BAD_BODY", "The body isn't valid JSON."); }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new StoreApiError(400, "BAD_BODY", "The body must be a JSON object.");
  return v as Record<string, unknown>;
}
