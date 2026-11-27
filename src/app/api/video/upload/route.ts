import { NextResponse, type NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { storeUpload } from "@/lib/services/video";

/**
 * The file-store fallback for video evidence (docs/30 §4) when YouTube isn't connected: the browser POSTs the
 * recording here (`?id=` from startVideoUpload); server actions are capped at a few MB, so it is a plain route.
 */
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const session = await requirePermission("video_evidence.record");
    const id = Number(req.nextUrl.searchParams.get("id"));
    const type = (req.headers.get("content-type") ?? "").split(";")[0]!;
    if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ ok: false, message: "No video" }, { status: 400 });
    const blob = await req.blob();
    const file = new File([blob], `video-${id}`, { type: type || blob.type });
    const db = await getDb();
    await db.transaction((tx) => storeUpload(tx, session, id, file));
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ ok: false, message: e instanceof AppError ? e.message : "The video could not be saved" }, { status: 400 });
  }
}
