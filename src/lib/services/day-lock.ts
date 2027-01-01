import "server-only";
import { and, eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { dayStartOf, shopDay } from "@/lib/dates";
import { fmtDate } from "@/lib/format";
import type { Tx } from "./stock";

/** The branch money belongs to, for the day check: `existing` = an entry already made is changed or removed. */
export type DayBranch = { id: number | null | undefined; existing?: boolean };

async function dayOf(tx: Tx, businessId: number, locationId: number, at: Date | string) {
  const [b] = await tx.select({ tz: s.businesses.timeZone, settings: s.businesses.settings, branch: s.locations.name }).from(s.businesses).innerJoin(s.locations, and(eq(s.locations.businessId, s.businesses.id), eq(s.locations.id, locationId))).where(eq(s.businesses.id, businessId));
  if (!b) return null;
  const h = dayStartOf(b); // the Daily money report counts by the shop's day
  const day = typeof at === "string" && at.length === 10 ? at : shopDay(new Date(at), b.tz, h);
  const [d] = await tx.select({ status: s.moneyDays.status }).from(s.moneyDays).where(and(eq(s.moneyDays.businessId, businessId), eq(s.moneyDays.locationId, locationId), eq(s.moneyDays.day, day)));
  return d ? { status: d.status, day, branch: b.branch, today: shopDay(new Date(), b.tz, h) } : null;
}

/**
 * A verified day of a branch (Daily money report) keeps its money: nothing can be dated into it afterwards, and an entry
 * on it can't be changed or removed, until a manager opens it again. Money taken today after the day was verified is
 * still recorded (a customer is standing there); the report shows it as added after closing.
 */
export async function assertDayOpen(tx: Tx, businessId: number, branch: DayBranch, at: Date | string) {
  if (branch.id == null) return;
  const d = await dayOf(tx, businessId, Number(branch.id), at);
  if (d?.status !== "verified" || (!branch.existing && d.day === d.today)) return;
  throw new AppError(`${fmtDate(d.day)} is verified for ${d.branch}. A manager can open it again in the Daily money report.`);
}

/** Moving money waits for the next day once the branch has counted and closed today. */
export async function assertDayTakesTransfers(tx: Tx, businessId: number, locationId: number, at: Date) {
  const d = await dayOf(tx, businessId, locationId, at);
  if (d && d.status !== "open") throw new AppError(`${d.branch} is already closed for today. Transfer the money on the next day.`);
}

/** A branch's day: open, closed or verified; null = it was not started. */
export async function dayStatus(db: Pick<Tx, "select">, businessId: number, locationId: number, day: string) {
  const [d] = await db.select({ status: s.moneyDays.status }).from(s.moneyDays).where(and(eq(s.moneyDays.businessId, businessId), eq(s.moneyDays.locationId, locationId), eq(s.moneyDays.day, day)));
  return d?.status ?? null;
}
