import { NextResponse, type NextRequest } from "next/server";
import { endImpersonation } from "@/lib/auth/session";

/** GET /admin/impersonate/stop?b=<business id> — end "Log in as" in this browser and go back to that business in Super admin. */
export async function GET(req: NextRequest) {
  const to = await endImpersonation(Number(req.nextUrl.searchParams.get("b")) || null);
  // relative, like /logout: behind nginx req.url's host isn't always the one the browser used
  return new NextResponse(null, { status: 303, headers: { Location: to } });
}
