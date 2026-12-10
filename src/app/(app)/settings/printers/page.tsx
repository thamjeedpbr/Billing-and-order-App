import { cookies } from "next/headers";
import { sql } from "drizzle-orm";
import { SimpleCrudPage, type SP } from "@/components/crud/SimpleCrudPage";
import { PrinterTools } from "@/components/print/PrinterTools";
import { CounterPrinterPanel } from "@/components/pos/CounterPrinter";
import { PREF_COOKIES } from "@/components/pos/device-prefs";
import { Card } from "@/components/ui";
import { chosenPrinter } from "@/lib/print/counter";
import { counterPrinters } from "@/lib/services/counter-print";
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
  const counter = can(session, "sale.print") ? await counterPrinters(db as never, session, null) : [];
  const choice = chosenPrinter((await cookies()).get(PREF_COOKIES.printer)?.value, bid, counter);
  return (
    <>
      <SimpleCrudPage cfgKey="printers" path="/settings/printers" searchParams={searchParams} />
      {can(session, "sale.print") && (
        <div className="mt-4 max-w-[560px]"><Card>
          <h2 className="mb-1 font-bold">Printer for this counter</h2>
          <CounterPrinterPanel businessId={bid} printers={counter} chosen={choice.printer} gone={choice.gone} />
        </Card></div>
      )}
      <PrinterTools printers={printers.map((p) => ({ ...p, id: Number(p.id), port: Number(p.port) }))} locations={locations.map((l) => ({ id: Number(l.id), name: l.name }))}
        agents={agents.map((a) => ({ ...a, lastSeenAt: a.lastSeenAt?.toISOString() ?? null }))}
        canTest={can(session, "printer.test_print")} canAgents={can(session, "printer.agents.manage")} />
    </>
  );
}
