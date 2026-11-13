"use server";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client";
import { businessOfPublicToken, withBusiness } from "@/lib/db/tenant";
import { AppError } from "@/lib/errors";
import { acceptQuoteSchema, acceptQuoteTx } from "@/lib/services/rental-extras";

/**
 * The customer accepts a rental quote from the public link (no login). It only records the name and the time — staff
 * still Confirm, which books the items — so a guessed or replayed request can't book, price or charge anything.
 */
export async function acceptRentalQuote(_prev: { ok: boolean; message: string } | null, form: FormData): Promise<{ ok: boolean; message: string }> {
  const parsed = acceptQuoteSchema.safeParse({ token: form.get("token"), name: form.get("name") });
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the form" };
  try {
    await withBusiness(businessOfPublicToken(parsed.data.token), async () => (await getDb()).transaction((tx) => acceptQuoteTx(tx, parsed.data)));
  } catch (e) {
    return { ok: false, message: e instanceof AppError ? e.message : "Something went wrong — please call the shop" };
  }
  revalidatePath(`/r/${parsed.data.token}`);
  return { ok: true, message: "Thank you — the shop will confirm your booking." };
}
