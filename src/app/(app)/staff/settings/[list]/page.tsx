import { notFound } from "next/navigation";
import { SimpleCrudPage, type SP } from "@/components/crud/SimpleCrudPage";
import { LinkTabs } from "@/components/ui";
import { ensureHrDefaults } from "@/lib/services/hrm";
import { requirePermission } from "@/lib/auth/session";

/** docs/32 — Staff › HR settings: paper types (with expiry and lead time), designations, departments, benefit types (allowances, tickets, insurance), leave types and holidays (H3). */
const LISTS = { papers: "hr-document-types", designations: "hr-designations", departments: "hr-departments", benefits: "hr-benefit-types", leave: "hr-leave-types", holidays: "hr-holidays" } as const;

export default async function HrSettingsList({ params, searchParams }: { params: Promise<{ list: string }>; searchParams: SP }) {
  const { list } = await params;
  const cfgKey = LISTS[list as keyof typeof LISTS];
  if (!cfgKey) notFound();
  await ensureHrDefaults(await requirePermission("hrm.view"));
  const tabs = <LinkTabs label="HR settings" value={list} href={(v) => `/staff/settings/${v}`} tabs={[{ value: "papers", label: "Paper types" }, { value: "designations", label: "Designations" }, { value: "departments", label: "Departments" }, { value: "benefits", label: "Benefit types" }, { value: "leave", label: "Leave types" }, { value: "holidays", label: "Holidays" }]} />;
  return <SimpleCrudPage cfgKey={cfgKey} path={`/staff/settings/${list}`} searchParams={searchParams} tabs={tabs} />;
}
