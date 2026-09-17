import "server-only";

/**
 * HMAC-SHA256 tokens for device cookies (KDS PIN unlock) and public display links (token queue).
 * Key: APP_SECRET, else an existing server-only secret — never a value the browser can see.
 */
function secret(): string {
  const k = process.env.APP_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.JOB_RUNNER_SECRET || process.env.DATABASE_URL;
  if (k) return k;
  if (process.env.NODE_ENV === "production") throw new Error("APP_SECRET is not configured");
  return "dev-only-signing-secret";
}

const enc = new TextEncoder();
// Imported once per secret — a CryptoKey is not per-request I/O (safe at module scope on Workers).
let cached: { secret: string; key: Promise<CryptoKey> } | null = null;
function hmacKey(): Promise<CryptoKey> {
  const k = secret();
  if (cached?.secret !== k) cached = { secret: k, key: crypto.subtle.importKey("raw", enc.encode(k), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]) };
  return cached.key;
}

export async function sign(purpose: string, value: string): Promise<string> {
  const mac = await crypto.subtle.sign("HMAC", await hmacKey(), enc.encode(`${purpose}:${value}`));
  return Array.from(new Uint8Array(mac)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time compare of a presented token with the expected one. */
export async function verify(purpose: string, value: string, token: string | null | undefined): Promise<boolean> {
  if (!token) return false;
  const expected = await sign(purpose, value);
  if (expected.length !== token.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}
