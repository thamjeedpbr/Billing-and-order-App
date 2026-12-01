import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { agentForKey, agentKeyBusiness } from "@/lib/services/print";
import { ackScaleJob } from "@/lib/services/scales";

/** POST — docs/35: the shop PC reports one scale send ({ success, error?, reply? }). Only its own location's, only handed-out ones. */
export const dynamic = "force-dynamic";
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const jobId = Number((await params).id);
    if (!Number.isInteger(jobId) || jobId <= 0) return NextResponse.json({ ok: false, error: "Invalid job ID" }, { status: 400 });
    const key = (req.headers.get("authorization") ?? req.headers.get("x-agent-key") ?? "").replace(/^Bearer\s+/i, "").trim();
    const body = (await req.json().catch(() => ({}))) as { success?: unknown; error?: unknown; reply?: unknown };
    return await withBusiness(agentKeyBusiness(key), async () => {
      const db = await getDb();
      const agent = await agentForKey(db, key);
      if (!agent) return NextResponse.json({ ok: false, error: "Unauthorized print agent" }, { status: 401 });
      const ok = await db.transaction((tx) => ackScaleJob(tx, { businessId: agent.businessId, locationId: agent.locationId }, jobId, Boolean(body.success ?? true),
        body.error ? String(body.error) : null, typeof body.reply === "string" ? body.reply : null));
      if (!ok) return NextResponse.json({ ok: false, error: "Job not found" }, { status: 404 });
      return NextResponse.json({ ok: true });
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ ok: false, error: "Something went wrong" }, { status: 500 });
  }
}
