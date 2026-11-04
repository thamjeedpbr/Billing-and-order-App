import { NextResponse } from "next/server";
import { latestRelease } from "@/lib/desktop/releases";

/**
 * /download/latest: the newest release as JSON — the Android app asks this to offer "Update available" (docs/23).
 * The desktop app reads its own update feed (electron-updater), not this.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const r = await latestRelease();
  if (!r) return NextResponse.json({ version: null }, { status: 503, headers: { "cache-control": "no-store" } });
  return NextResponse.json(
    { version: r.version, date: r.date, notes: r.notes, android: r.android?.url ?? null, windows: r.windows?.url ?? null, mac: r.mac?.url ?? null },
    { headers: { "cache-control": "public, max-age=300" } },
  );
}
