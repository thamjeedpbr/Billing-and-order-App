import { allow } from "@/lib/rate-limit";
import { isDesktop } from "@/lib/runtime";
import { registerClient } from "@/lib/mcp/oauth";
import { preflight, withCors } from "@/lib/mcp/url";

/** docs/26 — POST /oauth/register: dynamic client registration (RFC 7591), what an AI app does the first time it connects. */
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  if (isDesktop()) return new Response("Not found", { status: 404 });
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  if (!allow(`oauth-register:${ip ?? "unknown"}`, 200, 60 * 60_000)) return withCors(Response.json({ error: "slow_down", error_description: "Too many registrations — try again later" }, { status: 429 }));
  const body = await req.json().catch(() => null);
  const r = await registerClient(body, ip);
  return withCors(Response.json(r.json, { status: r.status, headers: { "cache-control": "no-store" } }));
}
export const OPTIONS = preflight;
