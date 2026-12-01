import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { withBusiness } from "@/lib/db/tenant";
import { agentForKey, agentKeyBusiness } from "@/lib/services/print";
import { claimScaleJobs, queueAutoSends } from "@/lib/services/scales";

/**
 * POST — docs/35: the shop PC (desktop app with a print-agent key) collects the scale sends of its location: lines to
 * send to a scale's IP and port, or a file to write into the scale software's folder. It reports each one with
 * /api/scales/jobs/[id]/ack. Same key as the print agent (Settings › Printers › Print agents).
 */
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  try {
    const key = (req.headers.get("authorization") ?? req.headers.get("x-agent-key") ?? "").replace(/^Bearer\s+/i, "").trim();
    return await withBusiness(agentKeyBusiness(key), async () => {
      const db = await getDb();
      const agent = await agentForKey(db, key);
      if (!agent) return NextResponse.json({ ok: false, error: "This print-agent key is not valid (removed, or mistyped)" }, { status: 401 });
      const who = { businessId: agent.businessId, locationId: agent.locationId };
      const jobs = await db.transaction(async (tx) => { await queueAutoSends(tx, who); return claimScaleJobs(tx, who); });
      await db.update(s.printAgents).set({ lastSeenAt: new Date() }).where(eq(s.printAgents.id, agent.id));
      return NextResponse.json({ ok: true, jobs });
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ ok: false, error: "Something went wrong" }, { status: 500 });
  }
}
