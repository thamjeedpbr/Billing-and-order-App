import { allow } from "@/lib/rate-limit";
import { isDesktop } from "@/lib/runtime";
import { backTo, findClient, makeTicket } from "@/lib/mcp/oauth";
import { CHALLENGE_RE, maxAccessFor, redirectMatches } from "@/lib/mcp/oauth-rules";
import { publicBase, resourceUrl } from "@/lib/mcp/url";

/**
 * docs/26 — GET /oauth/authorize. Checks the client, its exact redirect URI, PKCE (S256 only) and the resource, then
 * sends the browser to the consent page in the app with a signed ticket (30 minutes) carrying what was checked.
 * Until the redirect URI is known good, errors are shown here — never sent to an address we haven't checked.
 */
export const dynamic = "force-dynamic";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function page(title: string, body: string, status = 400) {
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<body style="font:14px system-ui,sans-serif;background:#f4f6fb;display:grid;place-items:center;min-height:100vh;margin:0">
<div style="background:#fff;border:1px solid #dde3ee;border-radius:10px;padding:24px;max-width:420px"><h1 style="font-size:18px;margin:0 0 8px">${esc(title)}</h1><p style="color:#5b6577;margin:0">${esc(body)}</p></div>`,
  { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

export async function GET(req: Request) {
  if (isDesktop()) return new Response("Not found", { status: 404 });
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (!allow(`oauth-authorize:${ip}`, 60, 60_000)) return page("Too many tries", "Wait a minute and connect again.", 429);
  const q = new URL(req.url).searchParams;
  const base = publicBase(req.url);
  const client = await findClient(q.get("client_id"));
  if (!client) return page("Can't connect this app", "The AI app isn't registered here (unknown client_id). Remove the connector in the app and add it again.");
  // left out only when the app registered exactly one (RFC 6749 §3.1.2.3); then the token request may leave it out too
  const redirectUri = q.get("redirect_uri") ?? (client.redirectUris.length === 1 ? client.redirectUris[0]! : "");
  if (!redirectUri || !redirectMatches(client.redirectUris, redirectUri)) return page("Can't connect this app", "The return address doesn't match the one this app registered.");

  const state = q.get("state");
  // Anyone can register an app (RFC 7591), so redirecting errors to an app that never finished a sign-in would make this
  // an open redirector (OAuth security BCP §4.11): show those here instead. Known apps get the redirect the spec asks for.
  const fail = (error: string, description: string) => client.lastUsedAt
    ? Response.redirect(backTo(redirectUri, { error, error_description: description, state, iss: base }), 302)
    : page("Can't connect this app", `${description}. Remove the connector in the app and add it again.`);

  if (q.get("response_type") !== "code") return fail("unsupported_response_type", "response_type must be code");
  const challenge = q.get("code_challenge") ?? "";
  if (q.get("code_challenge_method") !== "S256" || !CHALLENGE_RE.test(challenge)) return fail("invalid_request", "PKCE is required: code_challenge with code_challenge_method=S256");
  const resource = q.get("resource");
  if (resource && resource !== resourceUrl(base) && resource !== base) return fail("invalid_target", `resource must be ${resourceUrl(base)}`);
  if (state && state.length > 4096) return fail("invalid_request", "state is too long"); // returned byte for byte; some apps pack a lot in it

  const ticket = await makeTicket({ c: client.clientId, r: redirectUri, ch: challenge, st: state, a: maxAccessFor(q.get("scope")), res: resource });
  return Response.redirect(`${base}/ai/connect?t=${encodeURIComponent(ticket)}`, 302);
}
