import { can, requirePermission } from "@/lib/auth/session";
import { repairAgents, repairFormOptions } from "@/lib/services/repair-options";
import { repairSettings } from "@/lib/services/repair-settings";
import { getDb } from "@/lib/db/client";
import { issueNames } from "@/lib/services/repair-prices";
import { NewJobForm } from "@/components/repairs/NewJobForm";
import { brandCatalog, deviceSuggestions, repairScope } from "@/lib/services/repair";

/** New repair job (modules/repair.md §1): one or more devices of one customer. */
export default async function NewRepairPage() {
  const session = await requirePermission("repair.create");
  const [opts, suggestions, catalog, agents, issues] = await Promise.all([repairFormOptions(session), deviceSuggestions(session), brandCatalog(session), repairAgents(session), getDb().then((db) => issueNames(db as never, session.business!.id))]);
  const settings = { ...repairSettings(session.business!.settings), issues };
  return (
    <NewJobForm
      customers={opts.customers} locations={opts.locations} users={opts.users} methods={opts.methods} accounts={opts.accounts}
      defaultLocationId={opts.defaultLocationId} settings={settings} sym={session.business!.currencySymbol}
      canAssign={can(session, "repair.assign_technician")} defaultTechnicianId={repairScope(session) === "assigned" ? session.user.id : null}
      canPrint={can(session, "repair.print")} canBackdate={can(session, "repair.backdate")} canLearnChips={can(session, "repair.settings")} canEditPrice={can(session, "repair.edit_price")} suggestions={suggestions} catalog={catalog}
      agents={agents}
    />
  );
}
