import { can } from "@/lib/auth/session";
import { linkOrigin } from "@/lib/link-origin";
import { listTables, menuLocations } from "@/lib/services/qr-menu";
import { TablesCodes } from "@/components/qr-menu/TablesCodes";
import { qrGate } from "../gate";

export const dynamic = "force-dynamic";

/** docs/41 §4 — Tables & codes: each table or area has its own code to print. */
export default async function TablesPage() {
  const g = await qrGate("Tables & codes");
  if (!g.ok) return g.block;
  const [tables, locations, origin] = await Promise.all([listTables(g.session), menuLocations(g.session), linkOrigin(g.session.business!.id)]);
  return <TablesCodes tables={tables} locations={locations} origin={origin} canEdit={can(g.session, "qr_menu.tables")} />;
}
