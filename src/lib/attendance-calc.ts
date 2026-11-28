import type { AttendanceSummary, AttendanceStatus, PayBasis } from "@/lib/db/schema/hrm";

/**
 * docs/32 H3 — what a stretch of attendance means for pay. Pure (no database) so it is unit-tested.
 *
 * A day nobody marked counts as worked, unless it is the person's week-off or a holiday (then it is off).
 *   present  worked (on an off day: worked their day off)
 *   absent   not worked, not paid (an absence on an off day means nothing)
 *   half     half worked; the other half is leave when a leave type is on it, else unpaid
 *   leave    the whole day on leave: paid or unpaid by its type (no type = unpaid)
 *
 * Pay:  daily   days = worked + paid leave + days off worked
 *       hourly  hours = the hours typed on a day, else hours a day × what was worked (paid leave counts full days)
 *       others  unpaid days = absent + unpaid leave + plain half days × ½ (week-offs and holidays change nothing)
 *       every   overtime = the overtime typed on the days
 */

export type DayMark = {
  status: AttendanceStatus; paidLeave: boolean | null; hours: number | null; overtime: number;
};
export type Calendar = {
  /** 0 = Sunday … 6 = Saturday */
  weekOff: number[];
  /** yyyy-mm-dd → holiday name */
  holidays: Map<string, string> | Record<string, string>;
  marks: Map<string, DayMark>;
};

const ms = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const isoOf = (t: number) => new Date(t).toISOString().slice(0, 10);
export const weekday = (iso: string) => new Date(ms(iso)).getUTCDay();
export function days(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = ms(from); t <= ms(to); t += 86_400_000) out.push(isoOf(t));
  return out;
}
const holidayOf = (c: Pick<Calendar, "holidays">, d: string) => (c.holidays instanceof Map ? c.holidays.get(d) : c.holidays[d]) ?? null;
/** Their week-off or a holiday. */
export const isOff = (c: Pick<Calendar, "weekOff" | "holidays">, d: string) => c.weekOff.includes(weekday(d)) || holidayOf(c, d) != null;

/** Working days in a stretch (leave counts only these); a half day counts ½. */
export function workingDays(c: Pick<Calendar, "weekOff" | "holidays">, from: string, to: string, halfDay = false) {
  if (to < from) return 0;
  const n = days(from, to).filter((d) => !isOff(c, d)).length;
  return halfDay && from === to ? Math.min(n, 0.5) : n;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export type AttendancePay = { summary: AttendanceSummary; units: number; hours: number; unpaidDays: number; overtime: number };

/** Sum a person's attendance from `from` to `to` (already clipped to the days they were employed and paid). */
export function summarise(c: Calendar, from: string, to: string, hoursPerDay: number): AttendancePay {
  let workDays = 0, worked = 0, absent = 0, half = 0, paidLeave = 0, unpaidLeave = 0, offWorked = 0, hours = 0, overtime = 0, typedHours = false;
  for (const d of to < from ? [] : days(from, to)) {
    const m = c.marks.get(d);
    if (m) overtime += m.overtime || 0;
    if (m?.hours != null) typedHours = true;
    if (isOff(c, d)) {
      const w = m?.status === "present" ? 1 : m?.status === "half" ? 0.5 : 0;
      offWorked += w;
      hours += m?.hours ?? w * hoursPerDay;
      continue;
    }
    workDays++;
    if (!m || m.status === "present") { worked++; hours += m?.hours ?? hoursPerDay; continue; }
    if (m.status === "absent") { absent++; continue; }
    if (m.status === "leave") {
      if (m.paidLeave) { paidLeave++; hours += hoursPerDay; } else unpaidLeave++;
      continue;
    }
    // half day
    worked += 0.5;
    hours += m.hours ?? hoursPerDay / 2;
    if (m.paidLeave === true) { paidLeave += 0.5; hours += hoursPerDay / 2; } else if (m.paidLeave === false) unpaidLeave += 0.5; else half++;
  }
  const summary: AttendanceSummary = { workDays, worked: r2(worked), absent, half, paidLeave: r2(paidLeave), unpaidLeave: r2(unpaidLeave), offWorked: r2(offWorked), hours: typedHours ? r2(hours) : null, overtime: r2(overtime) };
  return { summary, units: r2(worked + paidLeave + offWorked), hours: r2(hours), unpaidDays: r2(absent + unpaidLeave + half / 2), overtime: r2(overtime) };
}

/** The three figures a payroll row takes from attendance, by how the person is paid. */
export function payFigures(basis: PayBasis, a: AttendancePay): { units: string | null; unpaidDays: string; overtimeHours: string } {
  if (basis === "daily") return { units: String(a.units), unpaidDays: "0", overtimeHours: String(a.overtime) };
  if (basis === "hourly") return { units: String(a.hours), unpaidDays: "0", overtimeHours: String(a.overtime) };
  return { units: null, unpaidDays: String(a.unpaidDays), overtimeHours: String(a.overtime) };
}
