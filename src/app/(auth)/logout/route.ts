import { NextResponse } from "next/server";
import { supabaseServer } from "@/lib/auth/session";
import { isDesktop } from "@/lib/runtime";

/** GET /logout — sign out (used by full-screen surfaces like the KDS that have no app shell). */
export async function GET(req: Request) {
  if (isDesktop()) await (await import("@/lib/desktop/login")).desktopSignOut();
  else await (await supabaseServer()).auth.signOut();
  return NextResponse.redirect(new URL("/login", req.url));
}
