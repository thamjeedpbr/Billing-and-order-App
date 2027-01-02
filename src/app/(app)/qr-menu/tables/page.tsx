import { can } from "@/lib/auth/session";
import { linkOrigin } from "@/lib/link-origin";
import { linkOptions, listTables, menuLocations } from "@/lib/services/qr-menu";
import { TablesCodes } from "@/components/qr-menu/TablesCodes";
import { agentModeOf } from "@/lib/commission-rules";
import { qrGate } from "../gate";

export const dynamic = "force-dynamic";

/** docs/41 §4 — Tables & codes: each table or area has its own code to print. */
export default async function TablesPage() {
  const g = await qrGate("Tables & codes");
  if (!g.ok) return g.block;
  const [tables, locations, origin, options] = await Promise.all([listTables(g.session), menuLocations(g.session), linkOrigin(g.session.business!.id), linkOptions(g.session)]);
  return <TablesCodes tables={tables} locations={locations} origin={origin} options={options} agentsOff={!!g.session.business!.enabledModules?.commissions && agentModeOf(g.session.business!.settings) === "logged_in_user"} canEdit={can(g.session, "qr_menu.tables")} />;
}
