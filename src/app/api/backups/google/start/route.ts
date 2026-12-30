import { NextResponse, type NextRequest } from "next/server";
import { can, getSession } from "@/lib/auth/session";
import { storageLocked } from "@/lib/files/config";
import { gdriveSignInUrl, secondCopyRow } from "@/lib/files/gdrive-connect";
import { isDesktop } from "@/lib/runtime";

/**
 * docs/31 §A4 — "Sign in with Google" for the second backup copy: `?business=<id>` from Super admin, without it the
 * signed-in company's own (Settings › Backups).
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (isDesktop()) return new NextResponse("On this PC, use Settings › Backups in the desktop app", { status: 400 });
  const session = await getSession();
  if (!session) return NextResponse.redirect(new URL("/login", req.url));
  const asked = Number(req.nextUrl.searchParams.get("business"));
  const by = asked ? "admin" as const : "own" as const;
  if (by === "admin" ? !session.user.isSuperAdmin : !session.business || !can(session, "settings.backup")) return new NextResponse("You can't connect Google Drive here", { status: 403 });
  const bid = by === "admin" ? asked : session.business!.id;
  if (by === "own") {
    if (session.sub?.readOnly || (await storageLocked(bid))) return new NextResponse("Backups are managed by your provider — ask them to make this change", { status: 403 });
    const second = await secondCopyRow(bid);
    if (second && second.mode !== "gdrive") return new NextResponse("Your provider has already set a second copy — ask them to change it", { status: 403 });
  }
  try {
    return NextResponse.redirect(await gdriveSignInUrl({ bid, uid: session.user.id, by }, req.nextUrl.origin));
  } catch (e) {
    return new NextResponse(e instanceof Error ? e.message : "Couldn't start the sign-in", { status: 400 });
  }
}
