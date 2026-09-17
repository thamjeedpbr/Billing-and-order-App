import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { agentForKey, claimJobs } from "@/lib/services/print";

export async function POST(req: Request) {
  try {
    const authHeader = req.headers.get("authorization") ?? req.headers.get("x-agent-key") ?? "";
    const db = await getDb();
    const agent = await agentForKey(db, authHeader.replace(/^Bearer\s+/i, "").trim());
    if (!agent) return NextResponse.json({ ok: false, error: "Unauthorized print agent" }, { status: 401 });

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const printerIds: number[] = Array.isArray(body?.printerIds)
      ? (body.printerIds as unknown[]).map(Number).filter((n: number) => Number.isInteger(n) && n > 0).slice(0, 50)
      : [];
    if (!printerIds.length) return NextResponse.json({ ok: true, jobs: [] });

    const jobs = await claimJobs(db, agent, printerIds);
    await db.update(s.printAgents).set({ lastSeenAt: new Date() }).where(eq(s.printAgents.id, agent.id));
    return NextResponse.json({ ok: true, jobs });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ ok: false, error: "Something went wrong" }, { status: 500 });
  }
}
