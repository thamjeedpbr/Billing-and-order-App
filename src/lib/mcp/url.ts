/**
 * docs/26 — the public address of the connector. Issuer and resource URLs must be the exact public https address or
 * sign-in fails behind a proxy, so APP_URL wins; the request's own origin is the fallback for development.
 */
export function publicBase(requestUrl: string): string {
  return (process.env.APP_URL ?? "").replace(/\/+$/, "") || new URL(requestUrl).origin;
}
export const resourceUrl = (base: string) => `${base}/mcp`;

/** CORS for the bearer-only endpoints: no cookies are read there, so any origin may call them. */
export const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id, accept",
  "access-control-expose-headers": "www-authenticate",
  "access-control-max-age": "86400",
};
export function withCors(res: Response): Response {
  for (const [k, v] of Object.entries(CORS_HEADERS)) res.headers.set(k, v);
  return res;
}
export const preflight = () => new Response(null, { status: 204, headers: CORS_HEADERS });
