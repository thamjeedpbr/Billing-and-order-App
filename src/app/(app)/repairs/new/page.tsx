import { can, requirePermission } from "@/lib/auth/session";
import { repairAgents, repairDeviceTypes, repairFormOptions } from "@/lib/services/repair-options";
import { repairSettings } from "@/lib/services/repair-settings";
import { NewJobForm } from "@/components/repairs/NewJobForm";
import { deviceSuggestions } from "@/lib/services/repair";

/** New repair job (modules/repair.md §1): one or more devices of one customer. */
export default async function NewRepairPage() {
  const session = await requirePermission("repair.create");
  const [opts, suggestions, agents] = await Promise.all([repairFormOptions(session), deviceSuggestions(session), repairAgents(session)]);
  const settings = repairSettings(session.business!.settings);
  return (
    <NewJobForm
      customers={opts.customers} locations={opts.locations} users={opts.users} methods={opts.methods} accounts={opts.accounts}
      defaultLocationId={opts.defaultLocationId} settings={settings} sym={session.business!.currencySymbol}
      canAssign={can(session, "repair.assign_technician")} defaultTechnicianId={can(session, "repair.view_assigned_only") ? session.user.id : null}
      canPrint={can(session, "repair.print")} canBackdate={can(session, "repair.backdate")} canLearnChips={can(session, "repair.settings")} suggestions={suggestions}
      deviceTypes={repairDeviceTypes(session)} agents={agents}
    />
  );
}
