import { LinkTabs } from "@/components/ui";

/** The HR settings tabs: the simple lists, then End of service (its own page). */
export function HrSettingsTabs({ value }: { value: string }) {
  return <LinkTabs label="HR settings" value={value} href={(v) => `/staff/settings/${v}`} tabs={[
    { value: "papers", label: "Paper types" }, { value: "designations", label: "Designations" }, { value: "departments", label: "Departments" },
    { value: "benefits", label: "Benefit types" }, { value: "leave", label: "Leave types" }, { value: "deductions", label: "Deduction rules" }, { value: "holidays", label: "Holidays" }, { value: "eos", label: "End of service" },
  ]} />;
}
