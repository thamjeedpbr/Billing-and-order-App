import { NextResponse } from "next/server";
import { latestRelease, releasesPage } from "@/lib/desktop/releases";

/** /download/windows, /download/mac, /download/android: a short link that always gives the newest installer (docs/18 §Releasing). */
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ os: string }> }) {
  const { os } = await params;
  if (os !== "windows" && os !== "mac" && os !== "android") return new NextResponse("Not found", { status: 404 });
  const file = (await latestRelease())?.[os];
  return NextResponse.redirect(file?.url ?? releasesPage(), 302);
}
