import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { HINT_COOKIE } from "@/lib/db/tenant";
import { endPushHere } from "@/lib/push-here";
import { clearImpersonation, impersonation, supabaseServer } from "@/lib/auth/session";
import { isDesktop } from "@/lib/runtime";

/**
 * GET /logout — sign out (used by full-screen surfaces like the KDS that have no app shell).
 * Only a real page load signs out: a Next.js <Link> prefetch (or any client-side RSC fetch) of this URL would otherwise
 * end the session the moment a "Sign out" button scrolled into view. Link to it with a plain <a href="/logout">.
 */
export async function GET(req: NextRequest) {
  const h = req.headers;
  if (h.get("next-router-prefetch") || h.get("rsc") || h.get("next-router-state-tree") || h.get("purpose") === "prefetch" || h.get("sec-purpose")?.includes("prefetch")) {
    return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }
  if (isDesktop()) await (await import("@/lib/desktop/login")).desktopSignOut();
  else { if (!(await impersonation())) await endPushHere(); await clearImpersonation(); await (await supabaseServer()).auth.signOut(); }
  (await cookies()).delete(HINT_COOKIE); // a screen link's business hint must not outlive the sign-in (lib/db/tenant.ts)
  // relative: behind the desktop server or a proxy, req.url's host isn't always the one the browser used
  // ?next= (the AI connect page's "Not you?"): sign in as someone else and come back — same-site paths only
  const next = req.nextUrl.searchParams.get("next") ?? "";
  const login = /^\/(?![\/\\])[^\\\s]*$/.test(next) ? `/login?next=${encodeURIComponent(next)}` : "/login";
  return new NextResponse(null, { status: 303, headers: { Location: login } });
}
