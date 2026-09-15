import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { ackJob } from "@/lib/services/print";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const jobId = Number(id);
    if (!jobId || isNaN(jobId)) {
      return NextResponse.json({ ok: false, error: "Invalid job ID" }, { status: 400 });
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const success = Boolean(body?.success ?? true);
    const error = body?.error ? String(body.error) : undefined;

    const db = await getDb();
    await ackJob(db, jobId, success, error);

    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : String(e) },
      { status: 500 }
    );
  }
}
