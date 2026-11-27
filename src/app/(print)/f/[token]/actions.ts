"use server";
import { businessOfPublicToken, withBusiness } from "@/lib/db/tenant";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { FEEDBACK_TOKEN_RE, googleClickedTx, submitFeedbackTx, submitSchema } from "@/lib/services/feedback";
import { allow, clientIp } from "@/lib/rate-limit";

type Res = { ok: true } | { ok: false; message: string };

/** The customer sends their stars (public: the token is the key; services/feedback.ts submitFeedbackTx). */
export async function submitFeedbackAction(token: string, raw: unknown): Promise<Res> {
  const t = String(token ?? "");
  if (!FEEDBACK_TOKEN_RE.test(t)) return { ok: false, message: "This link is not valid" };
  if (!allow(`feedback:${await clientIp()}`, 20, 10 * 60_000)) return { ok: false, message: "Too many tries — please wait a few minutes" };
  const parsed = submitSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Please tap the stars" };
  try {
    await withBusiness(businessOfPublicToken(t), async () => {
      const db = await getDb();
      await db.transaction((tx) => submitFeedbackTx(tx, t, parsed.data));
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof AppError ? e.message : "Something went wrong — please try again" };
  }
}

/** Noted when the customer opens the Google review button (so the shop sees who went on to review). */
export async function googleClickedAction(token: string): Promise<void> {
  const t = String(token ?? "");
  if (!FEEDBACK_TOKEN_RE.test(t) || !allow(`feedback-g:${await clientIp()}`, 20, 10 * 60_000)) return;
  try {
    await withBusiness(businessOfPublicToken(t), async () => googleClickedTx(await getDb(), t));
  } catch { /* not worth an error on the customer's screen */ }
}
