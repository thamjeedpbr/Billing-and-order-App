import "server-only";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { assertServerSession, type Session } from "@/lib/auth/session";
import { hrAlerts, today } from "./hrm";
import { staffLeave, calendars, bookLeaveTx, cancelLeaveTx, listLeave } from "./attendance";
import { staffAdvanceOpen } from "./money-post";
import { summarise } from "@/lib/attendance-calc";

/**
 * docs/32 H4 — My HR: a staff member who signs in sees their own payslips, papers, attendance and leave, and asks for
 * leave. Every read here is keyed on `session.user.id` — never on an id from the page — so nobody sees anyone else.
 */

type Db = Awaited<ReturnType<typeof getDb>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
const iso = (v: unknown) => (v == null || v === "" ? null : String(v).slice(0, 10));
/** "…4417": only the last four, for their own bank / IBAN. */
export const lastFour = (v: string | null | undefined) => (v ? `…${v.replace(/\s/g, "").slice(-4)}` : null);

export async function myHr(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id; const uid = session.user.id;
  const day = today(session), month = day.slice(0, 7);
  const [p] = await db.select({ profile: s.staffProfiles, designation: s.hrDesignations.name, location: s.locations.name })
    .from(s.staffProfiles).leftJoin(s.hrDesignations, eq(s.hrDesignations.id, s.staffProfiles.designationId)).leftJoin(s.locations, eq(s.locations.id, s.staffProfiles.locationId))
    .where(and(eq(s.staffProfiles.businessId, bid), eq(s.staffProfiles.userId, uid)));
  const [payslips, papers, leave, alerts, advance, payRow, cal, leaveTypes, requests] = await Promise.all([
    db.select({ id: s.payrollLines.id, periodFrom: s.payrollRuns.periodFrom, periodTo: s.payrollRuns.periodTo, cycle: s.payrollRuns.cycle, runNo: s.payrollRuns.runNo,
      gross: s.payrollLines.gross, deductions: s.payrollLines.deductions, advance: s.payrollLines.advanceRecovery, net: s.payrollLines.net,
      grand: s.documents.grandTotal, paid: s.documents.paidTotal, payDate: s.payrollRuns.payDate })
      .from(s.payrollLines).innerJoin(s.payrollRuns, eq(s.payrollRuns.id, s.payrollLines.runId)).leftJoin(s.documents, eq(s.documents.id, s.payrollLines.expenseDocumentId))
      .where(and(eq(s.payrollLines.businessId, bid), eq(s.payrollLines.userId, uid), isNull(s.payrollLines.cancelledAt), inArray(s.payrollRuns.status, ["approved", "paid"])))
      .orderBy(desc(s.payrollRuns.periodFrom), desc(s.payrollLines.id)).limit(12),
    db.select({ id: s.staffDocuments.id, type: s.hrDocumentTypes.name, number: s.staffDocuments.number, expiresOn: s.staffDocuments.expiresOn })
      .from(s.staffDocuments).innerJoin(s.hrDocumentTypes, eq(s.hrDocumentTypes.id, s.staffDocuments.documentTypeId))
      .where(and(eq(s.staffDocuments.businessId, bid), eq(s.staffDocuments.userId, uid), eq(s.staffDocuments.status, "current")))
      .orderBy(asc(s.hrDocumentTypes.sortOrder), asc(s.hrDocumentTypes.name)),
    staffLeave(session, uid),
    hrAlerts(db, bid, day, { userId: uid }),
    staffAdvanceOpen(db as never, bid, uid),
    db.select({ recovery: s.staffPay.advanceRecovery, hoursPerDay: s.staffPay.hoursPerDay }).from(s.staffPay)
      .where(and(eq(s.staffPay.businessId, bid), eq(s.staffPay.userId, uid), sql`${s.staffPay.effectiveFrom} <= ${day}::date`)).orderBy(desc(s.staffPay.effectiveFrom)).limit(1),
    calendars(db, bid, [uid], `${month}-01`, day),
    db.select({ id: s.hrLeaveTypes.id, name: s.hrLeaveTypes.name, paid: s.hrLeaveTypes.paid }).from(s.hrLeaveTypes)
      .where(and(eq(s.hrLeaveTypes.businessId, bid), isNull(s.hrLeaveTypes.deletedAt))).orderBy(asc(s.hrLeaveTypes.sortOrder)),
    listLeave(session, { userId: uid, limit: 12 }),
  ]);
  const c = cal.get(uid);
  const att = c ? summarise(c, `${month}-01`, day, Number(payRow[0]?.hoursPerDay ?? 8)).summary : null;
  const prof = p?.profile;
  return {
    name: [session.user.firstName, session.user.lastName].filter(Boolean).join(" "),
    hasProfile: !!prof, designation: p?.designation ?? null, location: p?.location ?? null, joinedOn: iso(prof?.joinedOn), status: prof?.status ?? null,
    bank: prof?.bankName || prof?.bankIban || prof?.bankAccountNo ? [prof?.bankName, prof?.bankIban ? `IBAN ${lastFour(prof.bankIban)}` : prof?.bankAccountNo ? `A/c ${lastFour(prof.bankAccountNo)}` : null].filter(Boolean).join(" · ") : null,
    payslips: payslips.map((x) => ({ ...x, periodFrom: iso(x.periodFrom)!, periodTo: iso(x.periodTo)!, payDate: iso(x.payDate)!,
      due: x.grand == null ? "0.00" : new Decimal(x.grand).minus(x.paid ?? 0).toFixed(2) })),
    papers: papers.map((x) => ({ ...x, number: x.number ? lastFour(x.number) : null, expiresOn: iso(x.expiresOn),
      daysLeft: x.expiresOn ? Math.round((Date.parse(iso(x.expiresOn)!) - Date.parse(day)) / 86_400_000) : null })),
    alerts: alerts.filter((a) => a.kind === "document" || a.kind === "missing").filter((a) => a.severity !== "upcoming"),
    leave: { year: leave.year, balances: leave.balances, requests },
    leaveTypes,
    attendance: att, month,
    advance: advance.toFixed(2), recovery: payRow[0]?.recovery ?? null,
  };
}

/** Ask for leave: always for themselves, always waiting for a manager. */
export async function askLeaveTx(tx: Tx, session: Session, input: { leaveTypeId: number; fromDay: string; toDay: string; halfDay: boolean; reason: string | null }) {
  const bid = session.business!.id;
  const [p] = await tx.select({ status: s.staffProfiles.status }).from(s.staffProfiles).where(and(eq(s.staffProfiles.businessId, bid), eq(s.staffProfiles.userId, session.user.id)));
  if (p && p.status !== "active" && p.status !== "on_leave") throw new AppError("You can't ask for leave after leaving");
  return bookLeaveTx(tx, session, { ...input, userId: session.user.id, approve: false });
}

/** Take back their own request while it is still waiting. */
export async function cancelMyLeaveTx(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const [r] = await tx.select({ userId: s.hrLeaveRequests.userId, status: s.hrLeaveRequests.status }).from(s.hrLeaveRequests)
    .where(and(eq(s.hrLeaveRequests.id, id), eq(s.hrLeaveRequests.businessId, bid), ne(s.hrLeaveRequests.status, "cancelled")));
  if (!r || r.userId !== session.user.id) throw new AppError("That request was not found");
  if (r.status !== "pending") throw new AppError("It has been decided already — ask your manager to change it");
  return cancelLeaveTx(tx, session, id);
}
