import { NextResponse } from "next/server";
import { supabaseServer } from "@/lib/auth/session";

/** GET /logout — sign out (used by full-screen surfaces like the KDS that have no app shell). */
export async function GET(req: Request) {
  const sb = await supabaseServer();
  await sb.auth.signOut();
  return NextResponse.redirect(new URL("/login", req.url));
}
