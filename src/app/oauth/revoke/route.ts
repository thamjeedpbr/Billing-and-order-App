import { allow } from "@/lib/rate-limit";
import { isDesktop } from "@/lib/runtime";
import { authenticateClient, readForm, revokeToken } from "@/lib/mcp/oauth";
import { preflight, withCors } from "@/lib/mcp/url";

/** docs/26 — POST /oauth/revoke (RFC 7009): closes the connection a token belongs to. Always 200, known or not. */
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  if (isDesktop()) return new Response("Not found", { status: 404 });
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (!allow(`oauth-revoke:${ip}`, 60, 60_000)) return withCors(Response.json({ error: "slow_down", error_description: "Too many requests" }, { status: 429 }));
  const form = await readForm(req);
  let clientId: string | null = null;
  if (form.client_id || req.headers.get("authorization")?.startsWith("Basic ")) {
    const c = await authenticateClient(form, req.headers.get("authorization"));
    if ("error" in c) return withCors(Response.json({ error: c.error, error_description: c.error_description }, { status: 401 }));
    clientId = c.clientId;
  }
  await revokeToken(form.token, clientId);
  return withCors(new Response(null, { status: 200, headers: { "cache-control": "no-store" } }));
}
export const OPTIONS = preflight;
