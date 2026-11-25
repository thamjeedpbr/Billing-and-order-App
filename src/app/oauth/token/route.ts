import { allow } from "@/lib/rate-limit";
import { isDesktop } from "@/lib/runtime";
import { authenticateClient, exchangeCode, readForm, refreshTokens } from "@/lib/mcp/oauth";
import { preflight, publicBase, resourceUrl, withCors } from "@/lib/mcp/url";

/** docs/26 — POST /oauth/token: authorization_code (with PKCE) and refresh_token grants. */
export const dynamic = "force-dynamic";
const NO_STORE = { "cache-control": "no-store", pragma: "no-cache" };

export async function POST(req: Request) {
  if (isDesktop()) return new Response("Not found", { status: 404 });
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (!allow(`oauth-token:${ip}`, 300, 60_000)) return withCors(Response.json({ error: "slow_down", error_description: "Too many requests" }, { status: 429, headers: NO_STORE }));
  const form = await readForm(req);
  const client = await authenticateClient(form, req.headers.get("authorization"));
  if ("error" in client) return withCors(Response.json({ error: client.error, error_description: client.error_description }, { status: client.status ?? 401, headers: NO_STORE }));
  const r = form.grant_type === "authorization_code" ? await exchangeCode(client, form, resourceUrl(publicBase(req.url)))
    : form.grant_type === "refresh_token" ? await refreshTokens(client, form)
    : { error: "unsupported_grant_type", error_description: "grant_type must be authorization_code or refresh_token", status: 400 };
  if ("error" in r) return withCors(Response.json({ error: r.error, error_description: r.error_description }, { status: r.status ?? 400, headers: NO_STORE }));
  return withCors(Response.json(r, { headers: NO_STORE }));
}
export const OPTIONS = preflight;
