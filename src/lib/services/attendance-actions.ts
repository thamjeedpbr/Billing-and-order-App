"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { ATTENDANCE_STATUSES } from "@/lib/db/schema";
import { atLocalDate } from "@/lib/dates";
import {
  attendanceMonth, setDayTx, markDayTx, setWeekOffTx, bookLeaveTx, decideLeaveTx, cancelLeaveTx, setBalanceTx, clockTx, myClock, leavePreview,
} from "./attendance";

/** docs/32 H3 — attendance, leave and clock actions: Zod parse → permission → service in one transaction. */

const txt = z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(500).nullable().default(null));
const needDay = z.string({ message: "Pick a date" }).regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date");
const id = z.coerce.number().int().positive();
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable().default(null));
const optNum = (max: number) => z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number({ message: "Enter a number" }).min(0, "0 or more").max(max).nullable().default(null));
const bool = (d: boolean) => z.preprocess((v) => (v == null ? d : v === true || v === "on" || v === "true" || v === "1"), z.boolean());
const optTime = z.preprocess((v) => (v === "" || v == null ? null : v), z.string().regex(/^\d{2}:\d{2}$/, "Pick a time").nullable().default(null));

const pages = (userId?: number | null) => {
  revalidatePath("/staff/attendance"); revalidatePath("/staff/leave");
  if (userId) revalidatePath(`/staff/${userId}`);
};

/** The grid for a month (anyone who can mark it, or see HR). */
export async function attendanceGrid(month: string, locationId: number | null) {
  const s = await requirePermission("hrm.view");
  return attendanceMonth(s, month, locationId);
}

export const setAttendanceDay = action({
  schema: z.object({
    userId: id, day: needDay, status: z.enum([...ATTENDANCE_STATUSES, "clear"]),
    hours: optNum(24), overtimeHours: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0, "0 or more").max(24)),
    inAt: optTime, outAt: optTime, note: txt, leaveTypeId: optInt,
  }),
  permission: "hrm.attendance.manage",
  run: async (input, session) => {
    if (input.inAt && input.outAt && input.outAt < input.inAt) throw new AppError("Out is before in", "outAt");
    // times are wall clock on the business's time zone
    const at = (hm: string | null) => (hm ? atLocalDate(`${input.day}T${hm}`, session.business?.timeZone).toISOString() : null);
    const inAt = at(input.inAt), outAt = at(input.outAt);
    const hours = input.hours ?? (inAt && outAt ? Math.round((Date.parse(outAt) - Date.parse(inAt)) / 36_000) / 100 : null);
    const r = await (await getDb()).transaction((t) => setDayTx(t, session, { ...input, inAt, outAt, hours })); pages(); return r;
  },
});

export const markAttendanceDay = action({
  schema: z.object({ day: needDay, userIds: z.array(id).min(1, "Nobody to mark").max(1000), status: z.enum(["present", "absent", "half", "clear"]) }),
  permission: "hrm.attendance.manage",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => markDayTx(t, session, input)); pages(); return r; },
});

export const setWeekOff = action({
  schema: z.object({ userIds: z.array(id).min(1, "Pick staff members").max(1000), days: z.array(z.coerce.number().int().min(0).max(6)).max(7) }),
  permission: "hrm.attendance.manage",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => setWeekOffTx(t, session, input)); pages(input.userIds.length === 1 ? input.userIds[0] : null); return r; },
});

// ───────── leave ─────────

const bookSchema = z.object({
  userId: z.coerce.number({ message: "Pick the staff member" }).int().positive("Pick the staff member"),
  leaveTypeId: z.coerce.number({ message: "Pick the leave" }).int().positive("Pick the leave"),
  fromDay: needDay, toDay: needDay, halfDay: bool(false), reason: txt, approve: bool(true),
});
export const bookLeave = action({
  schema: bookSchema, permission: "hrm.attendance.manage",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => bookLeaveTx(t, session, input)); pages(input.userId); return r; },
});
export async function previewLeave(input: { userId: number; leaveTypeId: number; fromDay: string; toDay: string; halfDay: boolean }) {
  const s = await requirePermission("hrm.attendance.manage");
  const p = bookSchema.pick({ userId: true, leaveTypeId: true, fromDay: true, toDay: true, halfDay: true }).safeParse(input);
  return p.success ? leavePreview(s, p.data) : null;
}
export const decideLeave = action({
  schema: z.object({ id, decision: z.enum(["approved", "rejected"]), note: txt }), permission: "hrm.attendance.manage",
  run: async ({ id, decision, note }, session) => { const r = await (await getDb()).transaction((t) => decideLeaveTx(t, session, id, decision, note)); pages(r.userId); return r; },
});
export const cancelLeave = action({
  schema: z.object({ id }), permission: "hrm.attendance.manage",
  run: async ({ id }, session) => { const r = await (await getDb()).transaction((t) => cancelLeaveTx(t, session, id)); pages(r.userId); return r; },
});
export const setLeaveBalance = action({
  schema: z.object({ userId: id, leaveTypeId: id, year: z.coerce.number().int().min(2000).max(2100), entitled: optNum(366), carried: optNum(366), notes: txt }),
  permission: "hrm.attendance.manage",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => setBalanceTx(t, session, input)); pages(input.userId); return r; },
});

// ───────── clock (top bar) ─────────

export async function clockState() {
  const s = await requirePermission("hrm.attendance.clock");
  return myClock(s);
}
export const clock = action({
  schema: z.object({ dir: z.enum(["in", "out"]) }), permission: "hrm.attendance.clock",
  run: async ({ dir }, session) => { const r = await (await getDb()).transaction((t) => clockTx(t, session, dir)); pages(session.user.id); return r; },
});
