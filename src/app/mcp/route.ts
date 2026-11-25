import { withPrincipal } from "@/lib/auth/session";
import { isDesktop } from "@/lib/runtime";
import { allow } from "@/lib/rate-limit";
import { bearer, findConnection, recordUsage, sessionFor, type Refusal } from "@/lib/mcp/auth";
import { ERR, handleBody } from "@/lib/mcp/protocol";
import { buildServer, type AuditRow } from "@/lib/mcp/tools";
import { preflight, publicBase as baseOf, withCors } from "@/lib/mcp/url";

const publicBase = (req: Request) => baseOf(req.url);

/**
 * docs/26 — the AI connector: POST /mcp, JSON-RPC 2.0 over stateless Streamable HTTP (plain JSON replies, no
 * sessions, no server push). Website only: shop PCs and tablets don't serve it.
 */
export const dynamic = "force-dynamic";


/** Header values are ASCII only: "Settings › AI assistants" becomes "Settings > AI assistants". */
const headerSafe = (v: string) => v.replace(/›/g, ">").replace(/[‘’]/g, "'").replace(/[“”"]/g, "'").replace(/[^\x20-\x7e]/g, "");

function unauthorized(req: Request, r: Refusal) {
  const base = publicBase(req);
  const headers: Record<string, string> = { "content-type": "application/json", "cache-control": "no-store" };
  // 401 tells the client where to start signing in (OAuth discovery, docs/26 slice 2)
  if (r.status === 401) headers["www-authenticate"] = r.error === "no_token" // RFC 6750 §3.1: no credentials sent → no error code, just where to sign in
    ? `Bearer realm="Billing & Order", resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`
    : `Bearer realm="Billing & Order", error="${r.error}", error_description="${headerSafe(r.message)}", resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`;
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message: r.message } }), { status: r.status, headers });
}

const rpcError = (status: number, code: number, message: string) =>
  Response.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status, headers: { "cache-control": "no-store", ...(status === 429 ? { "retry-after": "60" } : {}) } });

export async function POST(req: Request) {
  return withCors(await handle(req));
}

async function handle(req: Request): Promise<Response> {
  if (isDesktop()) return new Response("Not found", { status: 404 });
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  // Claude, ChatGPT … call for all their users from a few shared addresses, so the per-address limit is only a flood
  // guard; each assistant has its own limit below, and calls with a bad token get a tight one.
  if (!allow(`mcp:${ip}`, 1200, 60_000)) return rpcError(429, ERR.invalidRequest, "Too many requests — slow down and try again in a minute.");

  const found = await findConnection(bearer(req));
  if (!found.ok) {
    if (!allow(`mcp-bad:${ip}`, 60, 60_000)) return rpcError(429, ERR.invalidRequest, "Too many requests — slow down and try again in a minute.");
    return unauthorized(req, found);
  }
  const conn = found.conn;
  if (!allow(`mcp-conn:${conn.id}`, 120, 60_000)) return rpcError(429, ERR.invalidRequest, "Too many requests from this assistant — wait a minute.");

  let body: unknown;
  try { body = await req.json(); } catch { return rpcError(400, ERR.parse, "Parse error: the body must be JSON"); }

  const audit: AuditRow[] = [];
  try {
    return await withPrincipal({ authUserId: conn.authUserId, via: "mcp", connectionId: conn.id }, async () => {
      const auth = await sessionFor(conn);
      if (!auth.ok) return unauthorized(req, auth);
      const server = buildServer({ session: auth.session, access: conn.access, connectionName: conn.name, connectionId: conn.id, baseUrl: publicBase(req) }, (row) => audit.push(row));
      const out = await handleBody(server, body, (e) => console.error("[mcp]", e));
      return out.json === null
        ? new Response(null, { status: 202 })
        : Response.json(out.json, { status: out.status, headers: { "cache-control": "no-store" } });
    });
  } catch (e) {
    const { TenantUnavailableError } = await import("@/lib/db/tenant");
    if (e instanceof TenantUnavailableError) return rpcError(503, ERR.internal, e.reason === "disabled" ? "This business is switched off." : "The business isn't available right now — try again shortly.");
    console.error("[mcp]", e);
    return rpcError(500, ERR.internal, "Internal error");
  } finally {
    try { await recordUsage(conn, req, audit); } catch (e) { console.error("[mcp] audit", e); }
  }
}

const notAllowed = () => new Response("Method not allowed: this MCP server speaks JSON over POST only.", { status: 405, headers: { allow: "POST" } });
export const GET = () => withCors(notAllowed());
export const DELETE = () => withCors(notAllowed());
export const OPTIONS = preflight;
