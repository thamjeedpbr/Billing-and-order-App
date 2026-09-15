import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { claimJobs } from "@/lib/services/print";

export async function POST(req: Request) {
  try {
    const authHeader = req.headers.get("authorization") ?? req.headers.get("x-agent-key") ?? "";
    const apiKey = authHeader.replace(/^Bearer\s+/i, "").trim();

    const db = await getDb();
    const agent = apiKey
      ? await db.query.printAgents.findFirst({
          where: and(eq(s.printAgents.apiKeyHash, apiKey), eq(s.printAgents.isActive, true)),
        })
      : null;

    if (!agent) {
      return NextResponse.json({ ok: false, error: "Unauthorized print agent" }, { status: 401 });
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const printerIds: number[] = Array.isArray(body?.printerIds)
      ? (body.printerIds as unknown[]).map(Number).filter((n: number) => !isNaN(n))
      : [];

    if (!printerIds.length) {
      return NextResponse.json({ ok: true, jobs: [] });
    }

    const jobs = await claimJobs(db, agent.id, printerIds);

    // Update agent last seen
    await db.update(s.printAgents).set({ lastSeenAt: new Date() }).where(eq(s.printAgents.id, agent.id));

    return NextResponse.json({ ok: true, jobs });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : String(e) },
      { status: 500 }
    );
  }
}
