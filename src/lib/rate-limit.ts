import "server-only";
import { headers } from "next/headers";

/**
 * Best-effort request limiter for public pages (repair tracking `/t/[token]`, docs/25 §7 #1). Counts live in this
 * process / Worker isolate only — plain numbers, no I/O object, so keeping them at module scope is safe on Workers. A
 * determined client spread over isolates gets through; the real defence is the 22-character random token. Put a
 * Cloudflare rate-limiting rule on `/t/*` in front for a hard limit.
 */
const hits = new Map<string, number[]>();
let sweptAt = 0;

/** true = allowed. `limit` requests per `windowMs` per key. */
export function allow(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
  if (now - sweptAt > 60_000) {          // drop idle keys now and then so the map stays small
    sweptAt = now;
    for (const [k, t] of hits) if (!t.length || now - t[t.length - 1]! > windowMs) hits.delete(k);
  }
  const t = (hits.get(key) ?? []).filter((x) => now - x < windowMs);
  if (t.length >= limit) { hits.set(key, t); return false; }
  t.push(now); hits.set(key, t);
  return true;
}

/** The caller's IP as Cloudflare / the proxy reports it ("unknown" when nothing is set). */
export async function clientIp(): Promise<string> {
  const h = await headers();
  return h.get("cf-connecting-ip") ?? h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
}
