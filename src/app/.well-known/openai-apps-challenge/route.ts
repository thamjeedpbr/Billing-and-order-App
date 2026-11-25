/**
 * docs/26 — OpenAI's plugin portal checks we own the connector's domain: it gives a token, and this answers it as plain
 * text at /.well-known/openai-apps-challenge. The token is set in the server's environment (OPENAI_APPS_CHALLENGE), so
 * it can change without a release. Not set = 404, as before. Public (the auth proxy skips /.well-known/).
 */
export const dynamic = "force-dynamic";
export function GET() {
  const token = (process.env.OPENAI_APPS_CHALLENGE ?? "").trim();
  if (!token) return new Response("Not found", { status: 404 });
  return new Response(token, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}
