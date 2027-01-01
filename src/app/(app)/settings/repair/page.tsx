import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { hasRepairModels } from "@/lib/services/repair-prices";
import { repairSettings } from "@/lib/services/repair-settings";
import { RepairSettingsForm } from "@/components/repairs/RepairSettingsForm";

/** Settings › Repair (modules/repair.md §11): chips, condition checklist, warranty, approval %, inspection charge, terms. */
export default async function RepairSettingsPage() {
  const session = await requirePermission("repair.settings");
  const hasModels = await hasRepairModels((await getDb()) as never, session.business!.id);
  return <RepairSettingsForm hasModels={hasModels} initial={repairSettings(session.business!.settings)} sym={session.business!.currencySymbol} />;
}
