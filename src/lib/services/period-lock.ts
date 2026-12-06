import "server-only";
import { and, eq, inArray } from "drizzle-orm";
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

/**
 * A closed cash register is frozen like a locked period: its close counted the drawer against the payments on it, and
 * its report is read from those payments. Removing one of them (purchases deletePayment, cancelling a Money voucher)
 * would change a count already made — refused; the correction is a new entry today on an open register.
 */
export async function assertRegistersOpen(tx: Tx, businessId: number, paymentIds: number[]) {
  if (!paymentIds.length) return;
  const [r] = await tx.select({ closedAt: s.cashRegisters.closedAt, tz: s.businesses.timeZone }).from(s.payments)
    .innerJoin(s.cashRegisters, eq(s.cashRegisters.id, s.payments.cashRegisterId)).innerJoin(s.businesses, eq(s.businesses.id, s.payments.businessId))
    .where(and(eq(s.payments.businessId, businessId), inArray(s.payments.id, paymentIds), eq(s.cashRegisters.status, "closed"))).limit(1);
  if (r) throw new AppError(`This money went through a cash register that was closed${r.closedAt ? ` on ${fmtDate(r.closedAt, r.tz)}` : ""} — removing it would change that day's count. Enter the correction as new money in or out today instead.`);
}
