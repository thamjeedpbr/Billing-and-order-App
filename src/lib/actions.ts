import type { ZodType } from "zod";
import { requirePermission, ForbiddenError, UnauthenticatedError, type Session } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";
import { AppError } from "@/lib/errors";
export { AppError };

/**
 * docs/05 — wrapper for every server action: parse (Zod) → permission → service → typed result. Never throws to the client.
 */
export function action<I, O>(opts: { schema: ZodType<I>; permission: string; run: (input: I, session: Session) => Promise<O> }) {
  return async (raw: unknown): Promise<ActionResult<O>> => {
    const parsed = opts.schema.safeParse(raw);
    if (!parsed.success) {
      const fieldErrors: Record<string, string[]> = {};
      for (const i of parsed.error.issues) (fieldErrors[i.path.join(".")] ??= []).push(i.message);
      return { ok: false, error: { code: "VALIDATION", message: "Please check the highlighted fields.", fieldErrors } };
    }
    try {
      const session = await requirePermission(opts.permission);
      return { ok: true, data: await opts.run(parsed.data, session) };
    } catch (e) {
      if (e instanceof UnauthenticatedError) return { ok: false, error: { code: "UNAUTHENTICATED", message: "Please sign in." } };
      if (e instanceof ForbiddenError) return { ok: false, error: { code: "FORBIDDEN", message: `You need permission: ${e.permission}` } };
      if (e instanceof AppError) return { ok: false, error: e.field ? { code: "VALIDATION", message: e.message, fieldErrors: { [e.field]: [e.message] } } : { code: (e.code as "STOCK" | undefined) ?? "CONFLICT", message: e.message } };
      console.error(e);
      // Never forward a raw error: driver messages carry SQL, table and constraint names. Services use AppError for user-facing text.
      return { ok: false, error: { code: "INTERNAL", message: "Something went wrong. Try again." } };
    }
  };
}
