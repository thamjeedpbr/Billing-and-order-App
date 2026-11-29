import { notFound } from "next/navigation";
import { SimpleCrudPage, type SP } from "@/components/crud/SimpleCrudPage";
import { HrSettingsTabs } from "../tabs";
import { ensureHrDefaults } from "@/lib/services/hrm";
import { requirePermission } from "@/lib/auth/session";

/** docs/32 — Staff › HR settings: paper types (with expiry and lead time), designations, departments, benefit types (allowances, tickets, insurance), leave types and holidays (H3); End of service is its own page (H4). */
const LISTS = { papers: "hr-document-types", designations: "hr-designations", departments: "hr-departments", benefits: "hr-benefit-types", leave: "hr-leave-types", holidays: "hr-holidays" } as const;

export default async function HrSettingsList({ params, searchParams }: { params: Promise<{ list: string }>; searchParams: SP }) {
  const { list } = await params;
  const cfgKey = LISTS[list as keyof typeof LISTS];
  if (!cfgKey) notFound();
  await ensureHrDefaults(await requirePermission("hrm.view"));
  const tabs = <HrSettingsTabs value={list} />;
  return <SimpleCrudPage cfgKey={cfgKey} path={`/staff/settings/${list}`} searchParams={searchParams} tabs={tabs} />;
}
