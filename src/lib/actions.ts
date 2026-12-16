import type { ZodType } from "zod";
import { unstable_rethrow } from "next/navigation";
import { requirePermission, requireSession, requireSuperAdmin, ForbiddenError, ReadOnlyError, READ_ONLY_MESSAGE, UnauthenticatedError, type Session } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";
import { businessClosed, CLOSED_MESSAGE, AppError, syncOwnerMessage, syncOwnerOf } from "@/lib/errors";
import { withRequestCache } from "@/lib/request-cache";
export { AppError };

/**
 * docs/05 — wrapper for every server action: parse (Zod) → permission → service → typed result. Never throws to the client.
 */
export function action<I, O>(opts: { schema: ZodType<I>; permission: string; run: (input: I, session: Session) => Promise<O> }) {
  const fn = guarded(opts.schema, () => requirePermission(opts.permission), opts.run);
  META.set(fn, { schema: opts.schema, permission: opts.permission });
  return fn;
}

/**
 * docs/26 — what an action checks, so the AI connector's catalog can offer an action with its own schema and
 * permission instead of a copy. Read-only bookkeeping (a WeakMap keyed by the function; no I/O, nothing per request).
 */
export type ActionMeta = { schema: ZodType; permission: string | null };
const META = new WeakMap<object, ActionMeta>();
export const actionMeta = (fn: unknown): ActionMeta | null => (typeof fn === "function" ? META.get(fn) ?? null : null);

/**
 * For actions whose permission depends on the input (e.g. an attachment on a repair job vs a rental): signed-in check here,
 * the run must call `can()` and throw `ForbiddenError` itself.
 */
export function sessionAction<I, O>(opts: { schema: ZodType<I>; run: (input: I, session: Session) => Promise<O> }) {
  const fn = guarded(opts.schema, requireSession, opts.run);
  META.set(fn, { schema: opts.schema, permission: null });
  return fn;
}

/** The super admin area's actions (docs/19 §9): same contract, guarded by `users.is_super_admin` instead of a permission. */
export function superAction<I, O>(opts: { schema: ZodType<I>; run: (input: I, session: Session) => Promise<O> }) {
  return guarded(opts.schema, requireSuperAdmin, opts.run);
}

function guarded<I, O>(schema: ZodType<I>, auth: () => Promise<Session>, run: (input: I, session: Session) => Promise<O>) {
  const opts = { schema, run };
  // one request cache per call: the sign-in check, session and business database are looked up once (request-cache.ts)
  return (raw: unknown): Promise<ActionResult<O>> => withRequestCache(async (): Promise<ActionResult<O>> => {
    const parsed = opts.schema.safeParse(raw);
    if (!parsed.success) {
      const fieldErrors: Record<string, string[]> = {};
      for (const i of parsed.error.issues) (fieldErrors[i.path.join(".")] ??= []).push(i.message);
      return { ok: false, error: { code: "VALIDATION", message: "Please check the highlighted fields.", fieldErrors } };
    }
    try {
      const session = await auth();
      const data = await opts.run(parsed.data, session);
      pingSync(session.business?.id);
      return { ok: true, data };
    } catch (e) {
      unstable_rethrow(e); // redirect() / notFound() from the auth check (e.g. Super admin while "Log in as" is on)
      if (e instanceof UnauthenticatedError) return { ok: false, error: { code: "UNAUTHENTICATED", message: "Please sign in." } };
      if (e instanceof ReadOnlyError) return { ok: false, error: { code: "FORBIDDEN", message: READ_ONLY_MESSAGE } };
      if (e instanceof ForbiddenError) return { ok: false, error: { code: "FORBIDDEN", message: `You need permission: ${e.permission}` } };
      const { TenantUnavailableError } = await import("@/lib/db/tenant");
      if (e instanceof TenantUnavailableError) return { ok: false, error: { code: "FORBIDDEN", message: e.reason === "disabled" ? "This business is switched off — contact us to turn it back on." : e.reason === "moving" || e.reason === "returning" || e.reason === "offline_only" ? CLOSED_MESSAGE : "Your business isn't available right now — try again shortly." } };
      if (businessClosed(e)) return { ok: false, error: { code: "FORBIDDEN", message: CLOSED_MESSAGE } };
      if (e instanceof AppError) return { ok: false, error: e.field ? { code: "VALIDATION", message: e.message, fieldErrors: { [e.field]: [e.message] } } : { code: (e.code as "STOCK" | "ZATCA" | undefined) ?? "CONFLICT", message: e.message } };
      const owner = syncOwnerOf(e);
      if (owner) return { ok: false, error: { code: "CONFLICT", message: syncOwnerMessage(owner) } };
      console.error(e);
      // Never forward a raw error: driver messages carry SQL, table and constraint names. Services use AppError for user-facing text.
      return { ok: false, error: { code: "INTERNAL", message: "Something went wrong. Try again." } };
    }
  });
}

/**
 * After a successful action on the website: tell the company's PCs to pull now (near-instant sync, lib/sync/notify.ts).
 * Runs after the response is sent; outside a request (tests, scripts) it is simply skipped.
 */
function pingSync(businessId: number | null | undefined) {
  if (!businessId || process.env.APP_RUNTIME === "desktop") return;
  void (async () => {
    try {
      const { after } = await import("next/server");
      after(async () => (await import("@/lib/sync/notify")).notifySync(businessId, { onlyIfChanged: true }));
    } catch { /* not in a request */ }
  })();
}
