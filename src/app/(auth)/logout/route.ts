import { NextResponse } from "next/server";
import { clearImpersonation, supabaseServer } from "@/lib/auth/session";
import { isDesktop } from "@/lib/runtime";

/** GET /logout — sign out (used by full-screen surfaces like the KDS that have no app shell). */
export async function GET() {
  if (isDesktop()) await (await import("@/lib/desktop/login")).desktopSignOut();
  else { await clearImpersonation(); await (await supabaseServer()).auth.signOut(); }
  // relative: behind the desktop server or a proxy, req.url's host isn't always the one the browser used
  return new NextResponse(null, { status: 303, headers: { Location: "/login" } });
}
