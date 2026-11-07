import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { HINT_COOKIE } from "@/lib/db/tenant";
import { clearImpersonation, supabaseServer } from "@/lib/auth/session";
import { isDesktop } from "@/lib/runtime";

/** GET /logout — sign out (used by full-screen surfaces like the KDS that have no app shell). */
export async function GET() {
  if (isDesktop()) await (await import("@/lib/desktop/login")).desktopSignOut();
  else { await clearImpersonation(); await (await supabaseServer()).auth.signOut(); }
  (await cookies()).delete(HINT_COOKIE); // a screen link's business hint must not outlive the sign-in (lib/db/tenant.ts)
  // relative: behind the desktop server or a proxy, req.url's host isn't always the one the browser used
  return new NextResponse(null, { status: 303, headers: { Location: "/login" } });
}
