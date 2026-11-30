import { requirePermission, can } from "@/lib/auth/session";
import { ensureHrDefaults } from "@/lib/services/hrm";
import { ensureDeductionDefaults, listRules } from "@/lib/services/deductions";
import { PageHeader } from "@/components/ui";
import { DeductionRulesView } from "@/components/hrm/DeductionRules";
import { HrSettingsTabs } from "../tabs";

/** docs/32 §7.6 — HR settings › Deduction rules: PF, ESI, GOSI … by country, and the business's own. */
export default async function DeductionRulesPage() {
  const session = await requirePermission("hrm.view");
  await ensureHrDefaults(session);
  await ensureDeductionDefaults(session);
  const data = await listRules(session);
  return (
    <div>
      <PageHeader title="HR settings" tabs={<HrSettingsTabs value="deductions" />} />
      <DeductionRulesView data={data as never} sym={session.business!.currencySymbol} canEdit={can(session, "hrm.settings")} />
    </div>
  );
}
