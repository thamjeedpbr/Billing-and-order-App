/**
 * docs/26 — tokens of the AI connector. Random, with a recognisable prefix (so a leaked one is easy to spot and to
 * search for), and stored only as a SHA-256 hash. Pure: no I/O, safe at module scope on Workers.
 */
export const TOKEN_PREFIX = {
  /** OAuth access token (docs/26 slice 2) */
  access: "bo_mca_",
  /** OAuth refresh token (slice 2) */
  refresh: "bo_mcr_",
  /** personal access token, made on Settings › AI assistants */
  personal: "bo_pat_",
} as const;

const TOKEN_RE = /^bo_(mca|mcr|pat)_[A-Za-z0-9_-]{43}$/;

/** 32 random bytes, base64url (43 characters), after the prefix. */
export function newToken(prefix: string): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  let bin = "";
  for (const x of b) bin += String.fromCharCode(x);
  return prefix + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const looksLikeToken = (t: string) => TOKEN_RE.test(t);

export async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, "0")).join("");
}

/** What the screen shows to tell tokens apart: the prefix and 4 characters — never enough to use it. */
export const displayPrefix = (token: string) => `${token.slice(0, token.indexOf("_", 3) + 1 + 4)}…`;
