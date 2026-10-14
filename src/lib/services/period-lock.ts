import "server-only";
import { eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { localDay } from "@/lib/dates";
import { fmtDate } from "@/lib/format";
import type { Tx } from "./stock";

/**
 * Books closed (Accounts › Lock books): anything dated on or before `businesses.books_locked_until` is frozen — every
 * cancel / edit / delete of a document, payment, voucher or journal calls this with the record's own date first, so a
 * filed return or a closed day can no longer change underneath. Read inside the caller's transaction.
 */
export async function assertOpenPeriod(tx: Tx, businessId: number, at: Date | string) {
  const [b] = await tx.select({ until: s.businesses.booksLockedUntil, tz: s.businesses.timeZone }).from(s.businesses).where(eq(s.businesses.id, businessId));
  if (!b?.until) return;
  const day = typeof at === "string" && at.length === 10 ? at : localDay(new Date(at), b.tz);
  if (day <= b.until) throw new AppError(`Books are locked up to ${fmtDate(b.until)} — this entry is dated ${fmtDate(day)}. Unlock the period in Accounts to change it.`);
}
