import { protectedResourceMetadata } from "@/lib/mcp/metadata";
import { preflight, publicBase, withCors } from "@/lib/mcp/url";

/** docs/26 — /.well-known/oauth-protected-resource (and its /mcp form): where an AI app learns how to sign in. */
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  return withCors(Response.json(protectedResourceMetadata(publicBase(req.url)), { headers: { "cache-control": "public, max-age=3600" } }));
}
export const OPTIONS = preflight;
