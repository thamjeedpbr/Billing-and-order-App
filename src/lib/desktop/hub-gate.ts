import { NextResponse, type NextRequest } from "next/server";
import { approvalCode, clientIp, DEVICE_COOKIE, deviceCred, isLoopback, newCred, type GateAnswer } from "./hub-id";

/**
 * docs/18 §7h — the shop PC (a desktop app sharing on Wi-Fi) checks every request from another device: is it a known
 * device, waiting for the owner's approval, or turned off? The proxy asks the app server's /api/hub/gate (which owns the
 * database) and keeps each answer a few seconds, so a busy counter costs one lookup per few seconds, not per request.
 * The PC itself (loopback, or its own Wi-Fi address) is never checked. Nothing here runs on the website.
 */
export const hubGateOn = () => process.env.APP_RUNTIME === "desktop" && process.env.HOSTNAME === "0.0.0.0";

/** Pages a waiting or turned-off device may still open: the screen that says so, and its status poll. */
const OPEN = /^\/(hub-device|api\/hub\/me)(\/|$)/;
const COOKIE_YEARS = 10;

type Cached = { a: GateAnswer; until: number };
// one Map for the server process: answers about devices, not a connection or any I/O object (CLAUDE.md, Workers rule)
const cache = ((globalThis as { __boHubGate?: Map<string, Cached> }).__boHubGate ??= new Map<string, Cached>());

async function ask(req: NextRequest, cred: ReturnType<typeof deviceCred>, ip: string): Promise<GateAnswer> {
  const k = cred ? `${cred.via}:${cred.key}:${cred.secret}` : `ip:${ip}`;
  const hit = cache.get(k);
  if (hit && hit.until > Date.now()) return hit.a;
  let a: GateAnswer;
  try {
    const r = await fetch(`http://127.0.0.1:${process.env.PORT ?? "3017"}/api/hub/gate`, {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.JOB_RUNNER_SECRET ?? ""}`, "content-type": "application/json" },
      body: JSON.stringify({ ip, cred, ua: req.headers.get("user-agent")?.slice(0, 300) ?? null, session: req.cookies.get("bo_session")?.value ?? null }),
      cache: "no-store",
    });
    a = r.ok ? ((await r.json()) as GateAnswer) : { status: "active" };
  } catch {
    // the app server is this same process: if it can't answer, it can't serve the page either — don't add a second error
    a = { status: "active" };
  }
  if (cache.size > 2000) cache.clear();
  cache.set(k, { a, until: Date.now() + (a.status === "active" || a.status === "self" ? 5_000 : 2_000) });
  return a;
}

/** Returns a response to send instead of the page, or null to go on. `res` gets the browser's new device cookie, if any. */
export async function hubGate(req: NextRequest, res: NextResponse): Promise<NextResponse | null> {
  const ip = clientIp(req.headers);
  if (!ip || isLoopback(ip)) return null;
  let cred = deviceCred(req.headers, req.cookies.get(DEVICE_COOKIE)?.value);
  if (!cred) {
    // a browser's first visit: give it an id now (the app shells bring their own)
    const v = newCred();
    req.cookies.set(DEVICE_COOKIE, v);
    res.cookies.set(DEVICE_COOKIE, v, { httpOnly: true, sameSite: "lax", secure: false, path: "/", maxAge: COOKIE_YEARS * 365 * 86400 });
    cred = deviceCred(req.headers, v);
  }
  const a = await ask(req, cred, ip);
  const path = req.nextUrl.pathname;
  if (path === "/api/hub/me") return NextResponse.json({ ...a, code: a.code ?? (cred ? approvalCode(cred.key) : undefined) }, { headers: { "cache-control": "no-store" } });
  if (a.status === "self" || a.status === "active" || OPEN.test(path)) return null;
  // waiting, turned off, or a wrong secret: the screen that says so for a page, a plain refusal for anything else
  const navigate = req.method === "GET" && !req.headers.get("rsc") && !req.headers.get("next-action") && (req.headers.get("accept") ?? "").includes("text/html");
  const out = navigate
    ? NextResponse.rewrite(new URL("/hub-device", req.url))
    : new NextResponse(a.status === "pending" ? "This device is waiting for the shop PC to approve it." : "This device was turned off on the shop PC.", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
  for (const c of res.cookies.getAll()) out.cookies.set(c);
  // turned off: whoever was signed in on it is signed out
  if (a.status === "off") out.cookies.delete("bo_session");
  return out;
}
