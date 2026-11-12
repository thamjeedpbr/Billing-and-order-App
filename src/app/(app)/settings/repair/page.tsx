import { requirePermission } from "@/lib/auth/session";
import { repairSettings } from "@/lib/services/repair-settings";
import { RepairSettingsForm } from "@/components/repairs/RepairSettingsForm";

/** Settings › Repair (modules/repair.md §11): chips, condition checklist, warranty, approval %, inspection charge, terms. */
export default async function RepairSettingsPage() {
  const session = await requirePermission("repair.settings");
  return <RepairSettingsForm initial={repairSettings(session.business!.settings)} sym={session.business!.currencySymbol} />;
}
