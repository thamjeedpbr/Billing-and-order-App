"use server";
import { revalidatePath } from "next/cache";
import { businessOfPublicToken, withBusiness } from "@/lib/db/tenant";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { TRACK_TOKEN_RE, approveByToken } from "@/lib/services/repair";
import { allow, clientIp } from "@/lib/rate-limit";
import { pingRepairToken } from "@/lib/services/repair-live";

/**
 * The customer approves the higher bill from the tracking page. Public (no login): the token is the key, the job must be
 * waiting for approval and the amount must still be the one the page showed (services/repair.ts approveByToken).
 */
export async function approveFromLinkAction(token: string, seenTotal: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const t = String(token ?? "");
  if (!TRACK_TOKEN_RE.test(t)) return { ok: false, message: "This link is not valid" };
  if (!allow(`approve:${await clientIp()}`, 10, 10 * 60_000)) return { ok: false, message: "Too many tries — please wait a few minutes or call the shop" };
  try {
    await withBusiness(businessOfPublicToken(t), async () => {
      const db = await getDb();
      await db.transaction((tx) => approveByToken(tx, t, String(seenTotal ?? "")));
      await pingRepairToken(t); // live board / list refetch
    });
    revalidatePath(`/t/${t}`);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof AppError ? e.message : "Something went wrong — please call the shop" };
  }
}
