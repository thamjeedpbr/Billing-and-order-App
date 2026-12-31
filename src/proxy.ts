import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";

// Next 16 proxy (formerly middleware): refreshes the Supabase session cookie on every request (required by @supabase/ssr).
export async function proxy(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith("/m/")) return guestMenuPolicy(request);
  // the page asked for, so a signed-out print page can come back to it after login (lib/auth/page-session.ts)
  request.headers.set("x-bo-page", request.nextUrl.pathname + request.nextUrl.search);
  // A shared screen link (KDS / queue) carries its business: ?b=<id>.<sig> becomes the bo_b cookie, so the screen's
  // later requests and actions open that business's database (docs/20 §2). Checked where it is read (lib/db/tenant.ts).
  const hint = request.nextUrl.searchParams.get("b");
  if (hint && /^\d+\.[0-9a-f]{24}$/.test(hint)) request.cookies.set("bo_b", hint);
  let response = NextResponse.next({ request });
  if (hint && /^\d+\.[0-9a-f]{24}$/.test(hint)) response.cookies.set("bo_b", hint, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" && process.env.APP_RUNTIME !== "desktop", path: "/", maxAge: 60 * 60 * 24 * 365 });
  // the desktop app has its own signed session cookie and no Supabase (docs/18 §B2)
  if (process.env.APP_RUNTIME === "desktop") {
    // a shop PC sharing on Wi-Fi: is this device allowed? (docs/18 §7h)
    if (process.env.HOSTNAME === "0.0.0.0") {
      const { hubGate } = await import("@/lib/desktop/hub-gate");
      return (await hubGate(request, response)) ?? response;
    }
    return response;
  }
  const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        list.forEach(({ name, value }) => request.cookies.set(name, value));
        const hinted = response.cookies.get("bo_b");
        response = NextResponse.next({ request });
        if (hinted) response.cookies.set(hinted);
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });
  await sb.auth.getUser();
  return response;
}
/** Paying at the table opens Razorpay's own window, a frame from their site. */
const RAZORPAY = "https://*.razorpay.com";
/**
 * docs/41 — the public QR menu shows a design its shop pasted in. The design is cleaned when it is saved; this policy is
 * the second lock: only the page's own scripts run (a fresh nonce each time), whatever ends up in the page. No login
 * here, so no session is read.
 */
function guestMenuPolicy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID()), dev = process.env.NODE_ENV === "development";
  const policy = ["default-src 'self'", `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https:", "font-src 'self' data:",
    `connect-src 'self' ${RAZORPAY}${dev ? " ws:" : ""}`, `frame-src ${RAZORPAY}`, // 'strict-dynamic' makes a browser skip 'self' in script-src, which workers fall back to
    "worker-src 'self'", "manifest-src 'self'", "object-src 'none'", "base-uri 'none'", `form-action 'self' ${RAZORPAY}`, "frame-ancestors 'self'"].join("; ");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce); headers.set("content-security-policy", policy); // Next puts the nonce on its own scripts from this
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", policy);
  return response;
}
// /mcp, /.well-known/*, /oauth/*: the AI connector (docs/26) signs in with a bearer token, never the Supabase cookie
// /api/whatsapp/hook/*: WhatsApp providers' webhooks (docs/31), signed per number
// /api/store/*: the Store API (docs/27) — shop fronts on other domains, identified by their store key, never a cookie
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|api/health|api/version|api/store/|api/whatsapp/hook/|s/|i/|iv/|t/|r/|f/|mcp/?$|\\.well-known/|oauth/).*)"] };
