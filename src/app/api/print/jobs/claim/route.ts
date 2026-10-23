import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { withBusiness } from "@/lib/db/tenant";
import { liveTopic } from "@/lib/live";
import { toPrinterBytes } from "@/lib/print/escpos";
import { agentForKey, agentKeyBusiness, claimNetworkJobs } from "@/lib/services/print";

/**
 * POST — a print agent (the desktop app with a print-agent key) collects the queued jobs of its location's network
 * printers, as printer-ready bytes, plus the live channel to listen on so it collects the next one at once
 * (kitchen-orders.md §3). It prints them on the shop's network and reports each with /api/print/jobs/[id]/ack.
 */
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  try {
    const key = (req.headers.get("authorization") ?? req.headers.get("x-agent-key") ?? "").replace(/^Bearer\s+/i, "").trim();
    return await withBusiness(agentKeyBusiness(key), async () => {
      const db = await getDb();
      const agent = await agentForKey(db, key);
      if (!agent) return NextResponse.json({ ok: false, error: "This print-agent key is not valid (removed, or mistyped)" }, { status: 401 });
      const body = (await req.json().catch(() => ({}))) as { version?: unknown };
      const jobs = await claimNetworkJobs(db, { agentId: agent.id, businessId: agent.businessId, locationId: agent.locationId });
      await db.update(s.printAgents).set({ lastSeenAt: new Date(), version: typeof body.version === "string" ? body.version.slice(0, 20) : undefined }).where(eq(s.printAgents.id, agent.id));
      return NextResponse.json({
        ok: true,
        jobs: jobs.map((j) => ({ id: j.id, kind: j.kind, printer: { name: j.printer.name, ip: j.printer.ip, port: j.printer.port || 9100 }, data: Buffer.from(toPrinterBytes(j.payload, j.printer)).toString("base64") })),
        live: await liveTopic(agent.locationId),
      });
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ ok: false, error: "Something went wrong" }, { status: 500 });
  }
}
