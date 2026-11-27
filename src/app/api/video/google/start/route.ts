import { NextResponse, type NextRequest } from "next/server";
import { getSession, can } from "@/lib/auth/session";
import { seal } from "@/lib/db/secret-box";
import { platformSettings } from "@/lib/platform-settings";
import { videoSettings } from "@/lib/services/video-config";
import { googleAuthUrl } from "@/lib/services/youtube";

/**
 * Connect a YouTube channel (docs/30 §4): `?for=own` (Settings › Video evidence, video_evidence.settings) or
 * `?for=platform` (Super admin). The state is sealed (business, user, purpose, expiry) so the callback can trust it.
 */
export const dynamic = "force-dynamic";

const redirectUriOf = (req: NextRequest) => `${(process.env.APP_URL ?? "").replace(/\/+$/, "") || req.nextUrl.origin}/api/video/google/callback`;

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.redirect(new URL("/login", req.url));
  const forWhat = req.nextUrl.searchParams.get("for") === "platform" ? "platform" : "own";
  if (forWhat === "platform" ? !session.user.isSuperAdmin : !can(session, "video_evidence.settings")) return new NextResponse("You can't connect this channel", { status: 403 });
  const p = await platformSettings(["youtube.client_id"]);
  const own = forWhat === "own" ? videoSettings(session.business!.settings as Record<string, unknown>).own : null;
  const clientId = own?.clientId || p["youtube.client_id"];
  if (!clientId) return new NextResponse("No Google OAuth client is set up yet (Super admin › Integrations, or your own client in Settings › Video evidence)", { status: 400 });
  const state = await seal(JSON.stringify({ for: forWhat, bid: forWhat === "own" ? session.business!.id : null, uid: session.user.id, exp: Date.now() + 15 * 60_000 }));
  return NextResponse.redirect(googleAuthUrl({ clientId }, redirectUriOf(req), state));
}
