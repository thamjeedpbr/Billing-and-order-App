import { Suspense } from "react";
import Link from "next/link";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listStaff, ensureHrDefaults, hrOptions, hrAlertSummary, type StaffListQuery } from "@/lib/services/hrm";
import { staffPage } from "@/lib/services/hrm-actions";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, Select, TableSkeleton, Toolbar } from "@/components/ui";
import { StaffTable } from "@/components/hrm/StaffTable";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, num, str, PAGE_SIZE } from "@/lib/list-params";
import { EMPLOYMENT_TYPES } from "@/lib/db/schema";
import { EMPLOYMENT_LABELS } from "@/lib/hrm-labels";

/** docs/32 §11 — Staff (module hrm): everyone who works here, with or without a sign-in. */
export default async function StaffPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("hrm.view");
  await ensureHrDefaults(session);
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "active") as "active" | "left" | "all", papers = str(sp, "papers", "all") as "all" | "attention",
    type = str(sp, "type"), designationId = num(sp, "designation"), locationId = num(sp, "location"), sort = str(sp, "sort", "name");
  const params: StaffListQuery = { search: q, status, papers, type: type || undefined, designationId, locationId, sort };
  const link = linker("/staff", { q, status, papers, type, designation: designationId, location: locationId, sort }, { status: "active", papers: "all", sort: "name" });
  const o = await hrOptions(session);
  return (
    <div>
      <PageHeader title="Staff" desc="Everyone who works here — with or without a sign-in to the app"
        actions={<>
          <LinkButton href="/staff/reminders">Papers &amp; reminders</LinkButton>
          {can(session, "hrm.settings") && <LinkButton href="/staff/settings/papers">HR settings</LinkButton>}
          {can(session, "user.create") && <LinkButton href="/staff/new" variant="primary" hotkey="F2" data-hotkey="new">New staff member</LinkButton>}
        </>} />
      <Suspense fallback={null}><AlertStrip session={session} /></Suspense>
      <Toolbar>
        <form className="flex flex-wrap gap-1.5">
          <SearchBox defaultValue={q} placeholder="Search name, code, mobile…" className="w-64" hidden={{ status: status !== "active" ? status : undefined, papers: papers !== "all" ? papers : undefined, sort: sort !== "name" ? sort : undefined }} />
          <Select name="type" defaultValue={type} className="!w-36"><option value="">Any type</option>{EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{EMPLOYMENT_LABELS[t]}</option>)}</Select>
          {o.designations.length > 0 && <Select name="designation" defaultValue={designationId ?? ""} className="!w-40"><option value="">Any designation</option>{o.designations.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>}
          {o.locations.length > 1 && <Select name="location" defaultValue={locationId ?? ""} className="!w-40"><option value="">Any location</option>{o.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select>}
          <Button type="submit" variant="secondary">Find</Button>
          {(q || type || designationId || locationId) && <LinkButton href={link({ q: "", type: "", designation: "", location: "" })} variant="ghost">Clear</LinkButton>}
        </form>
        <span className="ml-auto" />
        <Segmented value={papers} href={(v) => link({ papers: v })} options={[{ value: "all", label: "All papers" }, { value: "attention", label: "Needs attention", tone: "amber" }]} />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "active", label: "Working", tone: "green" }, { value: "left", label: "Left" }, { value: "all", label: "All" }]} />
      </Toolbar>
      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={5} />}><Grid session={session} params={params} sort={sort} sortLink={link({ sort: "__SORT__" })} q={q} /></Suspense>
    </div>
  );
}

async function Grid({ session, params, sort, sortLink, q }: { session: Session; params: StaffListQuery; sort: string; sortLink: string; q: string }) {
  const list = await listStaff(session, { ...params, page: 1, pageSize: PAGE_SIZE });
  return <StaffTable initial={list} loadMore={staffPage.bind(null, params)} sort={sort} sortLink={sortLink}
    empty={<EmptyState title={q ? "No matches" : "No staff here"} action={!q && can(session, "user.create") ? <LinkButton href="/staff/new" variant="primary">Add a staff member</LinkButton> : undefined} />} />;
}

/** One line above the list when papers need attention: expired · expiring this week · this month · missing. */
async function AlertStrip({ session }: { session: Session }) {
  const a = await hrAlertSummary(session);
  if (!a.expired && !a.month && !a.missing) return null;
  return (
    <Link href="/staff/reminders" className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] hover:bg-amber-100">
      <span className="font-semibold text-amber-900">Papers &amp; dates</span>
      {a.expired > 0 && <span className="font-semibold text-red-700">{a.expired} expired</span>}
      {a.week > 0 && <span className="text-amber-900">{a.week} due this week</span>}
      {a.month > a.week && <span className="text-amber-900">{a.month - a.week} more this month</span>}
      {a.missing > 0 && <span className="text-amber-900">{a.missing} missing</span>}
      <span className="ml-auto font-semibold text-accent">Open →</span>
    </Link>
  );
}
