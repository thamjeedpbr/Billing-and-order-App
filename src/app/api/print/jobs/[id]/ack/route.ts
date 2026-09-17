import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { ackJob, agentForKey } from "@/lib/services/print";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const jobId = Number(id);
    if (!Number.isInteger(jobId) || jobId <= 0) return NextResponse.json({ ok: false, error: "Invalid job ID" }, { status: 400 });

    // Same credential as claim: only the agent's own business's jobs, and only ones that were handed out.
    const authHeader = req.headers.get("authorization") ?? req.headers.get("x-agent-key") ?? "";
    const db = await getDb();
    const agent = await agentForKey(db, authHeader.replace(/^Bearer\s+/i, "").trim());
    if (!agent) return NextResponse.json({ ok: false, error: "Unauthorized print agent" }, { status: 401 });

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const success = Boolean(body?.success ?? true);
    const error = body?.error ? String(body.error) : undefined;

    if (!(await ackJob(db, agent, jobId, success, error))) return NextResponse.json({ ok: false, error: "Job not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ ok: false, error: "Something went wrong" }, { status: 500 });
  }
}
