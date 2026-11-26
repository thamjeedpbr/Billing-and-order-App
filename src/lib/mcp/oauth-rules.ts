/**
 * docs/26 slice 2 — the OAuth 2.1 rules that need no database: redirect URIs, PKCE, scopes → access, and how a client
 * is named on the consent screen. Pure, so the tests pin them down.
 */
export const ACCESS_TTL_S = 60 * 60;            // access token: 1 hour
export const REFRESH_TTL_S = 90 * 24 * 60 * 60; // refresh token: 90 days, sliding
export const CODE_TTL_S = 10 * 60;              // authorization code: 10 minutes, one use
export const TICKET_TTL_S = 30 * 60;            // consent ticket: 30 minutes
export const REFRESH_GRACE_S = 60;              // the previous refresh token still works this long (a retried request)
export const SCOPES = ["read", "write"] as const;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const BAD_SCHEMES = new Set(["javascript:", "data:", "file:", "vbscript:", "about:", "blob:", "filesystem:", "ws:", "wss:"]);

/** A redirect URI a client may register: https anywhere, http only to this computer, or an app's own scheme. */
export function redirectUriProblem(uri: string): string | null {
  let u: URL;
  try { u = new URL(uri); } catch { return "not a URL"; }
  if (u.hash) return "must not have a #fragment";
  if (u.username || u.password) return "must not carry a user name or password";
  if (u.protocol === "https:") return u.hostname ? null : "needs a host";
  if (u.protocol === "http:") return LOOPBACK.has(u.hostname) ? null : "http is allowed only for localhost / 127.0.0.1 — use https";
  if (BAD_SCHEMES.has(u.protocol)) return `${u.protocol} is not allowed`;
  // a native app's private-use scheme (cursor://, vscode://, com.example.app:/…)
  return /^[a-z][a-z0-9+.-]*:$/.test(u.protocol) ? null : "unknown scheme";
}

/**
 * Does the redirect URI in a request match one the client registered? Exact match — except that a loopback address
 * may use any port (RFC 8252 §7.3: a desktop app gets a free port each time it starts).
 */
export function redirectMatches(registered: readonly string[], given: string): boolean {
  if (registered.includes(given)) return true;
  let g: URL;
  try { g = new URL(given); } catch { return false; }
  if (g.protocol !== "http:" || !LOOPBACK.has(g.hostname)) return false;
  return registered.some((r) => {
    try {
      const u = new URL(r);
      return u.protocol === "http:" && u.hostname === g.hostname && u.pathname === g.pathname && u.search === g.search;
    } catch { return false; }
  });
}

export const isLoopback = (uri: string) => { try { const u = new URL(uri); return u.protocol === "http:" && LOOPBACK.has(u.hostname); } catch { return false; } };

const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
export const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

export const b64url = (bytes: Uint8Array) => {
  let bin = "";
  for (const x of bytes) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/** PKCE S256: base64url(sha256(verifier)) must equal the challenge sent to /authorize. */
export async function pkceMatches(verifier: string, challenge: string): Promise<boolean> {
  if (!VERIFIER_RE.test(verifier) || !CHALLENGE_RE.test(challenge)) return false;
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const got = b64url(d);
  let diff = got.length ^ challenge.length;
  for (let i = 0; i < Math.min(got.length, challenge.length); i++) diff |= got.charCodeAt(i) ^ challenge.charCodeAt(i);
  return diff === 0;
}

/**
 * The most a request may be granted: asking only for `read` caps it at read; asking for `write`, or for nothing,
 * lets the user choose on the consent screen. A read-only request can never be approved as write.
 */
export function maxAccessFor(scope: string | null | undefined): "read" | "write" {
  const asked = (scope ?? "").split(/\s+/).filter(Boolean);
  return asked.includes("read") && !asked.includes("write") ? "read" : "write";
}
export const scopeFor = (access: "read" | "write") => (access === "write" ? "read write" : "read");

/** Known AI apps and the domains they really come from. */
const BRANDS: Array<{ re: RegExp; domains: string[] }> = [
  { re: /claude|anthropic/i, domains: ["claude.ai", "claude.com", "anthropic.com"] },
  { re: /chat ?gpt|openai/i, domains: ["chatgpt.com", "openai.com"] },
  { re: /gemini|google/i, domains: ["google.com", "gemini.google.com"] },
  { re: /cursor/i, domains: ["cursor.com", "cursor.sh"] },
  { re: /vs ?code|visual studio|copilot|github|microsoft/i, domains: ["vscode.dev", "visualstudio.com", "github.com", "microsoft.com"] },
  { re: /perplexity/i, domains: ["perplexity.ai"] },
  { re: /mistral|le chat/i, domains: ["mistral.ai"] },
  { re: /windsurf|codeium/i, domains: ["windsurf.com", "codeium.com"] },
];
const hostOf = (uri: string | null | undefined) => { try { return uri ? new URL(uri).hostname.toLowerCase() : null; } catch { return null; } };
const under = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/**
 * How the consent screen names a client. A name that claims a known brand is shown as such only when the client's
 * https redirect address is on that brand's own domain; otherwise "Unverified app (host)". Apps that sign in through
 * this computer (localhost) or their own scheme can't prove where they come from, so they're marked too.
 */
export function clientDisplay(name: string, redirectUris: readonly string[]): { title: string; claimed: string; host: string; verified: boolean; local: boolean } {
  const hosts = redirectUris.map((u) => (isLoopback(u) ? null : hostOf(u))).filter((h): h is string => !!h && h.includes("."));
  const local = hosts.length === 0;
  const host = hosts[0] ?? (redirectUris.some(isLoopback) ? "this computer" : (redirectUris[0]?.split(":")[0] ?? "unknown") + " app");
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80) || "AI app";
  const brand = BRANDS.find((b) => b.re.test(clean));
  const verified = !!brand && !local && hosts.every((h) => brand.domains.some((d) => under(h, d)));
  if (brand && !verified) return { title: `Unverified app (${host})`, claimed: clean, host, verified: false, local };
  return { title: clean, claimed: clean, host, verified, local };
}

/** The AI apps that have a chat website the top band's AI button can open (docs/26 › AI button). */
export const WEB_CHATS = {
  chatgpt: { label: "ChatGPT", url: "https://chatgpt.com/", domains: ["chatgpt.com", "openai.com"] },
  claude: { label: "Claude", url: "https://claude.ai/new", domains: ["claude.ai", "claude.com", "anthropic.com"] },
  gemini: { label: "Gemini", url: "https://gemini.google.com/app", domains: ["gemini.google.com", "google.com"] },
  perplexity: { label: "Perplexity", url: "https://www.perplexity.ai/", domains: ["perplexity.ai"] },
  mistral: { label: "Le Chat", url: "https://chat.mistral.ai/chat", domains: ["mistral.ai"] },
} as const;
export type WebChatKey = keyof typeof WEB_CHATS;

/** Which chat website a signed-in client is — only a verified one (its name and its own domain agree), else null. */
export function webChatFor(name: string, redirectUris: readonly string[]): WebChatKey | null {
  const shown = clientDisplay(name, redirectUris);
  if (!shown.verified) return null;
  const host = shown.host;
  for (const [key, c] of Object.entries(WEB_CHATS) as Array<[WebChatKey, (typeof WEB_CHATS)[WebChatKey]]>) if (c.domains.some((d) => under(host, d))) return key;
  return null;
}
