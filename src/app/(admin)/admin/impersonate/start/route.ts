import { NextResponse, type NextRequest } from "next/server";
import { impersonateOwner, impersonateUser } from "@/lib/services/platform";

/**
 * POST /admin/impersonate/start {businessId, userId?}: begin "Log in as" (the owner when there is no userId); the page
 * then does a full load of "/". A route handler, not a server action: a server action that sets a cookie re-renders the
 * page it was called from, and the Super admin layout, seeing the new cookie, redirects to /admin/impersonate/stop —
 * which ended it again at once. Same checks as the actions (super admin only, logged); same-site requests only.
 */
export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  let sameSite = false;
  try { sameSite = !!origin && !!host && new URL(origin).host === host; } catch { /* malformed Origin */ }
  if (!sameSite) return NextResponse.json({ ok: false, error: { code: "FORBIDDEN", message: "Open Super admin on this site and try again." } }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { businessId?: unknown; userId?: unknown } | null;
  const r = body?.userId != null
    ? await impersonateUser({ businessId: body.businessId, userId: body.userId })
    : await impersonateOwner({ businessId: body?.businessId });
  return NextResponse.json(r, { status: r.ok ? 200 : 400 });
}
