import { sql } from "drizzle-orm";
import { SimpleCrudPage, type SP } from "@/components/crud/SimpleCrudPage";
import { PrinterTools } from "@/components/print/PrinterTools";
import { can, requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { listPrintAgents } from "@/lib/services/print";

export default async function Page({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("printer.manage");
  const db = await getDb();
  const bid = session.business!.id;
  const [printers, locations, agents] = await Promise.all([
    db.execute<{ id: number; name: string; connection: string; ip: string | null; port: number; profile: string }>(sql`select id, name, connection, ip_address as ip, port, profile from printers where business_id = ${bid} and is_active order by name`),
    db.execute<{ id: number; name: string }>(sql`select id, name from locations where business_id = ${bid} and is_active and deleted_at is null order by id`),
    listPrintAgents(db as never, bid),
  ]);
  return (
    <>
      <SimpleCrudPage cfgKey="printers" path="/settings/printers" searchParams={searchParams} />
      <PrinterTools printers={printers.map((p) => ({ ...p, id: Number(p.id), port: Number(p.port) }))} locations={locations.map((l) => ({ id: Number(l.id), name: l.name }))}
        agents={agents.map((a) => ({ ...a, lastSeenAt: a.lastSeenAt?.toISOString() ?? null }))}
        canTest={can(session, "printer.test_print")} canAgents={can(session, "printer.agents.manage")} />
    </>
  );
}
