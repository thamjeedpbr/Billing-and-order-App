import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { attendanceMonth, listLeave } from "@/lib/services/attendance";
import { ensureHrDefaults, today as todayOf } from "@/lib/services/hrm";
import { LinkButton, PageHeader, Toolbar } from "@/components/ui";
import { AttendanceGrid, EveryoneWorked, WeekOffButton } from "@/components/hrm/AttendanceGrid";
import { LocationPick } from "@/components/hrm/LocationPick";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { str, num } from "@/lib/list-params";

const shift = (m: string, n: number) => { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 7); };

/** docs/32 H3 — Staff › Attendance: the month grid; payroll takes days, unpaid days and overtime from it. */
export default async function AttendancePage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("hrm.view");
  await ensureHrDefaults(session);
  const sp = await searchParams;
  const today = todayOf(session);
  const month = /^\d{4}-\d{2}$/.test(str(sp, "month", "")) ? str(sp, "month", "") : today.slice(0, 7);
  const loc = num(sp, "loc") ?? null;
  const canEdit = can(session, "hrm.attendance.manage");
  const [grid, waiting] = await Promise.all([attendanceMonth(session, month, loc), canEdit ? listLeave(session, { status: "pending", limit: 99 }) : Promise.resolve([])]);
  const href = (m: string, l: number | null = loc) => `/staff/attendance?${new URLSearchParams({ month: m, ...(l ? { loc: String(l) } : {}) })}`;
  const title = new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const ids = grid.people.map((p) => p.userId);
  const inMonth = today.slice(0, 7) === month;
  // the week-off shared by everyone shown, if they all have the same
  const same = grid.people.length && grid.people.every((p) => p.weekOff.join() === grid.people[0]!.weekOff.join()) ? grid.people[0]!.weekOff : [];
  return (
    <div>
      <PageHeader title="Attendance" desc="Mark only who was off — every other day counts as worked; payroll pays from it"
        actions={<>
          <LinkButton href="/staff/leave">Leave{waiting.length ? <span className="ml-1.5 rounded-full bg-brand-soft px-1.5 text-[11.5px] font-semibold text-brand-2">{waiting.length}</span> : null}</LinkButton>
          {canEdit && <WeekOffButton userIds={ids} current={same} />}
          {canEdit && inMonth && <EveryoneWorked day={today} userIds={ids} />}
        </>} />
      <Toolbar>
        <LinkButton href={href(shift(month, -1))} className="!h-8 !px-2.5" aria-label="Previous month">‹</LinkButton>
        <b className="px-1.5 text-[15px]">{title}</b>
        <LinkButton href={href(shift(month, 1))} className="!h-8 !px-2.5" aria-label="Next month">›</LinkButton>
        {!inMonth && <Link href={href(today.slice(0, 7))} className="text-[13px] font-semibold text-accent hover:underline">This month</Link>}
        {grid.locations.length > 1 && <LocationPick value={loc} locations={grid.locations} month={month} />}
        <Link href="/staff/settings/holidays" className="ml-auto text-[13px] font-semibold text-accent hover:underline">Holidays</Link>
      </Toolbar>
      <AttendanceGrid grid={grid} canEdit={canEdit} />
    </div>
  );
}
