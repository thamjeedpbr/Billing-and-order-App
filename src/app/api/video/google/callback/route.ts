import { NextResponse, type NextRequest } from "next/server";
import { appOrigin } from "@/lib/app-origin";
import { inArray, sql } from "drizzle-orm";
import { getSession } from "@/lib/auth/session";
import { open, seal } from "@/lib/db/secret-box";
import { getDb, getControlDb, schema as s } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { platformSettings } from "@/lib/platform-settings";
import { videoSettings } from "@/lib/services/video-config";
import { saveVideo } from "@/lib/services/video";
import { exchangeCode, myChannel } from "@/lib/services/youtube";
import { logEvent, logPlatform } from "@/lib/db/log";

/** Google sends the user back here with a code: keep the refresh token (sealed) and the channel (docs/30 §4). */
export const dynamic = "force-dynamic";

const redirectUriOf = (req: NextRequest) => `${appOrigin(req)}/api/video/google/callback`;

export async function GET(req: NextRequest) {
  const back = (path: string, msg: string) => NextResponse.redirect(new URL(`${path}?video=${encodeURIComponent(msg)}`, appOrigin(req)));
  const session = await getSession();
  if (!session) return NextResponse.redirect(new URL("/login", appOrigin(req)));
  let st: { for: "own" | "platform"; bid: number | null; uid: number; exp: number };
  try { st = JSON.parse(await open(req.nextUrl.searchParams.get("state") ?? "")); } catch { return new NextResponse("This link has expired — start again", { status: 400 }); }
  const page = st.for === "platform" ? "/admin/integrations" : "/settings/video-evidence";
  if (st.exp < Date.now() || st.uid !== session.user.id || (st.for === "own" && st.bid !== session.business?.id)) return back(page, "The connection timed out — try again");
  if (st.for === "platform" && !session.user.isSuperAdmin) return new NextResponse("Forbidden", { status: 403 });
  const code = req.nextUrl.searchParams.get("code");
  if (!code) return back(page, req.nextUrl.searchParams.get("error") === "access_denied" ? "Google access was not allowed" : "Google did not connect");
  try {
    const p = await platformSettings(["youtube.client_id", "youtube.client_secret"]);
    if (st.for === "own") {
      const v = videoSettings(session.business!.settings as Record<string, unknown>);
      const clientId = v.own.clientId || p["youtube.client_id"];
      const clientSecret = v.own.clientSecret ? await open(v.own.clientSecret) : p["youtube.client_secret"];
      if (!clientId || !clientSecret) return back(page, "No Google client is set up");
      const t = await exchangeCode({ clientId, clientSecret }, code, redirectUriOf(req));
      if (!t.refresh_token) return back(page, "Google gave no offline access — remove the app in your Google account's permissions and connect again");
      const ch = await myChannel(t.access_token);
      if (!ch) return back(page, "That Google account has no YouTube channel — create one first");
      const db = await getDb();
      await db.transaction(async (tx) => {
        await saveVideo(tx, session.business!.id, { ...v, channel: "own", own: { ...v.own, refreshToken: await seal(t.refresh_token!), channelId: ch.id, channelTitle: ch.title } });
        await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "business", entityId: session.business!.id, action: "video_channel_connected" }); // no channel name: it must go when the shop disconnects
      });
      return back(page, `Connected: ${ch.title}`);
    }
    if (!p["youtube.client_id"] || !p["youtube.client_secret"]) return back(page, "Save the Google client first");
    const t = await exchangeCode({ clientId: p["youtube.client_id"], clientSecret: p["youtube.client_secret"] }, code, redirectUriOf(req));
    if (!t.refresh_token) return back(page, "Google gave no offline access — try again");
    const ch = await myChannel(t.access_token);
    if (!ch) return back(page, "That Google account has no YouTube channel");
    const refresh = t.refresh_token;
    await withBusiness(null, async () => {
      const db = await getControlDb();
      const rows = [
        { key: "youtube.refresh_token", value: `${await seal(refresh)}|${refresh.slice(-4)}`, isSecret: true },
        { key: "youtube.channel_id", value: ch.id, isSecret: false },
      ];
      await db.transaction(async (tx) => {
        await tx.delete(s.platformSettings).where(inArray(s.platformSettings.key, rows.map((r) => r.key)));
        for (const r of rows) await tx.insert(s.platformSettings).values({ ...r, updatedBy: session.user.id, updatedAt: new Date() }).onConflictDoUpdate({ target: s.platformSettings.key, set: { value: r.value, isSecret: r.isSecret, updatedAt: sql`now()` } });
        await logPlatform(tx, { businessId: 0, userId: session.user.id, entity: "platform", entityId: 0, action: "youtube_connected", changes: { channel: ch.title } });
      });
    });
    return back(page, `Platform channel connected: ${ch.title}`);
  } catch (e) {
    return back(page, e instanceof Error ? e.message.slice(0, 200) : "Google did not connect");
  }
}
