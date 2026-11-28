import { requirePermission, can } from "@/lib/auth/session";
import { listLeave, balancesFor, leaveOptions } from "@/lib/services/attendance";
import { ensureHrDefaults, today as todayOf } from "@/lib/services/hrm";
import { Card, LinkButton, PageHeader, Segmented, Toolbar } from "@/components/ui";
import { BookLeaveButton, LeaveBalances, LeaveRequests } from "@/components/hrm/Leave";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { str, num } from "@/lib/list-params";

/** docs/32 H3 — Staff › Leave: requests (waiting first) and balances for the year; booking counts working days only. */
export default async function LeavePage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("hrm.view");
  await ensureHrDefaults(session);
  const sp = await searchParams;
  const today = todayOf(session);
  const tab = str(sp, "tab", "requests") === "balances" ? "balances" : "requests";
  const status = str(sp, "status", "pending");
  const year = num(sp, "year") ?? Number(today.slice(0, 4));
  const canEdit = can(session, "hrm.attendance.manage");
  const [rows, waiting, bal, opts] = await Promise.all([
    tab === "requests" ? listLeave(session, { status: status === "all" ? null : status }) : Promise.resolve([]),
    listLeave(session, { status: "pending", limit: 99 }),
    tab === "balances" ? balancesFor(session, year) : Promise.resolve(null),
    canEdit ? leaveOptions(session) : Promise.resolve(null),
  ]);
  const href = (v: Record<string, string | number>) => `/staff/leave?${new URLSearchParams(Object.fromEntries(Object.entries({ tab, status, year, ...v }).map(([k, x]) => [k, String(x)])))}`;
  return (
    <div>
      <PageHeader title="Leave" desc="Who is off, and how much they have left"
        actions={<>
          <LinkButton href="/staff/attendance">Attendance</LinkButton>
          <LinkButton href="/staff/settings/leave">Leave types</LinkButton>
          {opts && <BookLeaveButton opts={opts} today={today} />}
        </>} />
      <Toolbar>
        <Segmented value={tab} href={(v) => href({ tab: v })} options={[{ value: "requests", label: `Requests${waiting.length ? ` · ${waiting.length} waiting` : ""}` }, { value: "balances", label: `Balances ${year}` }]} />
        {tab === "requests"
          ? <Segmented value={status} href={(v) => href({ status: v })} options={[{ value: "pending", label: "Waiting", tone: "amber" }, { value: "approved", label: "Approved", tone: "blue" }, { value: "all", label: "All" }]} />
          : <div className="flex items-center gap-1"><LinkButton href={href({ year: year - 1 })} className="!h-8 !px-2.5">‹ {year - 1}</LinkButton><LinkButton href={href({ year: year + 1 })} className="!h-8 !px-2.5">{year + 1} ›</LinkButton></div>}
      </Toolbar>
      <Card className="!p-0">
        {tab === "requests" ? <LeaveRequests rows={rows} canEdit={canEdit} /> : <LeaveBalances people={bal!.people} balances={bal!.balances} year={year} canEdit={canEdit} />}
      </Card>
    </div>
  );
}
