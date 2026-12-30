import { NextResponse, type NextRequest } from "next/server";
import { can, getSession } from "@/lib/auth/session";
import { storageLocked } from "@/lib/files/config";
import { connectGdrive, readConnectState } from "@/lib/files/gdrive-connect";

/** Google sends the person back here with a code (docs/31 §A4): the Drive becomes the second backup copy. */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.redirect(new URL("/login", req.url));
  const q = req.nextUrl.searchParams;
  const st = await readConnectState(q.get("state") ?? "");
  if (!st || st.uid !== session.user.id) return new NextResponse("This sign-in has expired — start again", { status: 400 });
  if (st.by !== "own" ? !session.user.isSuperAdmin : st.bid !== session.business?.id || !can(session, "settings.backup") || (await storageLocked(st.bid))) return new NextResponse("Forbidden", { status: 403 });
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "") || req.nextUrl.origin;
  const back = (msg: string) => NextResponse.redirect(new URL(st.by === "platform" ? `/admin/storage?gdrive=${encodeURIComponent(msg)}` : st.by === "admin" ? `/admin/businesses/${st.bid}?tab=storage&gdrive=${encodeURIComponent(msg)}` : `/settings/backups?gdrive=${encodeURIComponent(msg)}`, origin));
  const code = q.get("code");
  if (!code) return back(q.get("error") === "access_denied" ? "Google access was not allowed" : "Google did not connect");
  try {
    const email = await connectGdrive(st, code, req.nextUrl.origin);
    return back(`Google Drive connected${email ? `: ${email}` : ""}`);
  } catch (e) {
    return back(e instanceof Error ? e.message.slice(0, 200) : "Google did not connect");
  }
}
