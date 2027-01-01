import "server-only";
import { allow, clientIp } from "@/lib/rate-limit";

/** docs/41 §9 — the guest page's own requests. A whole shop shares one address, so the limit only stops a flood. */
export const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
export const flood = async (what: string, perMinute: number) => (allow(`qr-${what}:${await clientIp()}`, perMinute, 60_000) ? null : reply({ ok: false, message: "Too many at once. Wait a minute, then try again." }, 429));
/** Only this site's own page may post here, and only a cart's worth. */
export async function readPost(req: Request): Promise<unknown> {
  const site = req.headers.get("sec-fetch-site");
  if ((site && site !== "same-origin") || !req.headers.get("content-type")?.startsWith("application/json")) return null;
  const text = await req.text();
  if (text.length > 40_000) return null;
  try { return JSON.parse(text) as unknown; } catch { return null; }
}
