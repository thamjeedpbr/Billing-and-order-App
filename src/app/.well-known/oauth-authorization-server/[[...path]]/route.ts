import { authorizationServerMetadata } from "@/lib/mcp/metadata";
import { preflight, publicBase, withCors } from "@/lib/mcp/url";

/** docs/26 — /.well-known/oauth-authorization-server: the OAuth endpoints of the connector. */
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  return withCors(Response.json(authorizationServerMetadata(publicBase(req.url)), { headers: { "cache-control": "public, max-age=3600" } }));
}
export const OPTIONS = preflight;
