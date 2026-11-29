import { requirePermission, can } from "@/lib/auth/session";
import { ensureHrDefaults } from "@/lib/services/hrm";
import { ensureEosDefaults, eosSettings } from "@/lib/services/settlement";
import { PageHeader } from "@/components/ui";
import { EosRuleForm } from "@/components/hrm/Settlement";
import { HrSettingsTabs } from "../tabs";

/** docs/32 §9 — HR settings › End of service: the rule by country (bands, resignation shares, cap) and what counts. */
export default async function EosSettingsPage() {
  const session = await requirePermission("hrm.view");
  await ensureHrDefaults(session);
  await ensureEosDefaults(session);
  const { rule, benefits, leaves } = await eosSettings(session);
  return (
    <div>
      <PageHeader title="HR settings" tabs={<HrSettingsTabs value="eos" />} />
      <EosRuleForm rule={rule} benefits={benefits} leaves={leaves} sym={session.business!.currencySymbol} canEdit={can(session, "hrm.settings")} />
    </div>
  );
}
