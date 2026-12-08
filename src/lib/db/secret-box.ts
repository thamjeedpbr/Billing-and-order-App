/**
 * Database addresses of businesses (docs/20 §3) are stored encrypted: AES-256-GCM with DB_CRED_KEY (32 bytes, base64,
 * a server secret — generate with `openssl rand -base64 32`). WebCrypto, so it runs on Workers and Node alike.
 * Format: v1.<iv b64url>.<ciphertext b64url>.
 */
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function key(): Promise<CryptoKey> {
  const raw = process.env.DB_CRED_KEY;
  // The desktop app has no DB_CRED_KEY: its own database (setups A–C) seals with a key made from the install's own
  // APP_SECRET (kept in the OS keychain, desktop/src/secrets.ts) — e.g. the PC's ZATCA device key (docs/36 §9). Setup D
  // writes to the website's database, whose sealed values the website must open, so it gets no key of its own.
  if (!raw && process.env.APP_RUNTIME === "desktop" && process.env.DESKTOP_SETUP !== "direct" && process.env.APP_SECRET) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`secret-box:${process.env.APP_SECRET}`));
    return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
  }
  if (!raw) throw new Error("DB_CRED_KEY is not configured");
  const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  if (bytes.length !== 32) throw new Error("DB_CRED_KEY must be 32 bytes (base64)");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(), new TextEncoder().encode(text)));
  return `v1.${b64u(iv)}.${b64u(ct)}`;
}

export async function open(sealed: string): Promise<string> {
  const [v, iv, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !ct) throw new Error("unknown sealed format");
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(iv) }, await key(), unb64u(ct)));
}

/** postgres://user:•••@host:port/db — what the super admin sees after saving. */
export function maskUrl(url: string): string {
  try { const u = new URL(url); if (u.password) u.password = "•••"; return u.toString(); } catch { return "(invalid address)"; }
}
