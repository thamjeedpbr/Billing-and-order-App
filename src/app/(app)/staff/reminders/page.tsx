import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { requirePermission, can } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { hrAlerts, ensureHrDefaults, today } from "@/lib/services/hrm";
import { Card, LinkButton, PageHeader, Segmented, Stat, Toolbar } from "@/components/ui";
import { AlertList, AddReminderButton } from "@/components/hrm/Reminders";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str } from "@/lib/list-params";

/** docs/32 §6 — every staff date in one list: papers expiring, missing, contracts / probation ending, reminders. */
export default async function StaffRemindersPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("hrm.view");
  await ensureHrDefaults(session);
  const sp = await searchParams;
  const view = str(sp, "view", "now") as "now" | "90" | "365", kind = str(sp, "kind", "all");
  const link = linker("/staff/reminders", { view, kind }, { view: "now", kind: "all" });
  const db = await getDb(); const bid = session.business!.id;
  const all = await hrAlerts(db, bid, today(session), { horizon: view === "now" ? 0 : Number(view) });
  const shown = all.filter((a) => (view === "now" ? a.severity !== "upcoming" : true) && (kind === "all" || (kind === "papers" ? a.kind === "document" || a.kind === "missing" : kind === "dates" ? a.kind === "contract" || a.kind === "probation" : kind === "benefits" ? a.kind === "entitlement" || a.kind === "cover" : a.kind === "reminder")));
  const now = all.filter((a) => a.severity !== "upcoming");
  const [reminders, staff] = await Promise.all([
    db.select({ id: s.staffReminders.id, userId: s.staffReminders.userId, title: s.staffReminders.title, dueOn: s.staffReminders.dueOn, remindDays: s.staffReminders.remindDays, repeatMonths: s.staffReminders.repeatMonths, notes: s.staffReminders.notes })
      .from(s.staffReminders).where(and(eq(s.staffReminders.businessId, bid), isNull(s.staffReminders.deletedAt), isNull(s.staffReminders.doneAt))),
    db.select({ id: s.users.id, name: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))` }).from(s.users)
      .where(and(eq(s.users.businessId, bid), isNull(s.users.deletedAt), eq(s.users.isActive, true), eq(s.users.isSuperAdmin, false))).orderBy(asc(s.users.firstName)),
  ]);
  const manage = can(session, "hrm.manage");
  return (
    <div>
      <PageHeader title="Papers & reminders" desc="ID, passport, visa and other papers, insurance and tickets before they run out; contracts and probation ending; your own reminders"
        actions={<><LinkButton href="/staff">Staff</LinkButton>{manage && <AddReminderButton staff={staff} />}</>} />
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Expired / overdue" value={now.filter((a) => a.severity === "expired").length} tone={now.some((a) => a.severity === "expired") ? "red" : "neutral"} />
        <Stat label="Due in 7 days" value={now.filter((a) => a.severity === "due" && (a.daysLeft ?? 99) <= 7).length} tone="amber" />
        <Stat label="Due within their reminder" value={now.filter((a) => a.severity === "due").length} />
        <Stat label="Papers missing" value={now.filter((a) => a.severity === "missing").length} tone={now.some((a) => a.severity === "missing") ? "amber" : "neutral"} />
      </div>
      <Toolbar>
        <Segmented value={kind} href={(v) => link({ kind: v })} options={[{ value: "all", label: "Everything" }, { value: "papers", label: "Papers" }, { value: "dates", label: "Contracts & probation" }, { value: "benefits", label: "Tickets & insurance" }, { value: "reminders", label: "Reminders" }]} />
        <span className="ml-auto" />
        <Segmented value={view} href={(v) => link({ view: v })} options={[{ value: "now", label: "Needs attention", tone: "amber" }, { value: "90", label: "Next 90 days" }, { value: "365", label: "Next year" }]} />
      </Toolbar>
      <Card><AlertList alerts={shown} reminders={reminders} canManage={manage} empty={view === "now" ? "Nothing needs attention — every paper is valid and no reminder is due." : "Nothing in this period."} /></Card>
    </div>
  );
}
