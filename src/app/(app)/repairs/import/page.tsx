import { can, requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { issueNames } from "@/lib/services/repair-prices";
import { repairLocations } from "@/lib/services/repair-options";
import { repairSettings } from "@/lib/services/repair-settings";
import { RepairImport } from "@/components/repairs/RepairImport";

/** modules/repair.md §Import from Excel: many customers and items from one file. */
export default async function RepairImportPage() {
  const session = await requirePermission("repair.create");
  const [locations, issues] = await Promise.all([repairLocations(session), getDb().then((db) => issueNames(db as never, session.business!.id))]);
  const mine = session.user.defaultLocationId;
  return <RepairImport settings={{ ...repairSettings(session.business!.settings), issues }} sym={session.business!.currencySymbol} locations={locations}
    defaultLocationId={mine && locations.some((l) => l.id === mine) ? mine : locations[0]?.id ?? null} canAddCustomer={can(session, "contact.customer.create")} />;
}
