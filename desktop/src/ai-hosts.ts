/**
 * Which pages the AI panel (ai-panel.ts) keeps inside its own browser view. No Electron here, so tests can load it.
 *
 * Signing in to a chat site walks through several hosts. Google's sign-in, after the password, hops through
 * accounts.youtube.com and the country's own Google domain (accounts.google.co.in, google.com.sa, …) to set its
 * cookies; any hop we send to the user's browser leaves the sign-in half done in the panel and the user signed in
 * only in their browser, never back in the app.
 */
const INSIDE = [
  "chatgpt.com", "openai.com", "oaistatic.com", "oaiusercontent.com", "claude.ai", "claude.com", "anthropic.com",
  "gemini.google.com", "google.com", "gstatic.com", "googleusercontent.com", "youtube.com", "perplexity.ai", "mistral.ai",
  "apple.com", "microsoftonline.com", "live.com", "microsoft.com", "auth0.com", "clerk.com", "workos.com",
];
const under = (host: string, d: string) => host === d || host.endsWith("." + d);
/** google.co.in, google.com.sa, google.ae, google.de … (google.com itself is in INSIDE) */
const GOOGLE_COUNTRY = /(^|\.)google\.(com?\.)?[a-z]{2}$/;

/**
 * A chat site or a sign-in page it sends you to: stays in the panel. `site` = the app's own website hosts
 * (erp.quikpair.com): a chat site connecting to Quikpair (its Connectors setting) opens Quikpair's sign-in and
 * "Allow" pages, which must finish in the panel or the chat never learns it was connected.
 */
export const inside = (url: string, site: readonly string[] = []) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (INSIDE.some((d) => under(u.hostname, d)) || GOOGLE_COUNTRY.test(u.hostname) || site.includes(u.hostname));
  } catch { return false; }
};

/** The first page of an OAuth sign-in (a chat site connecting to another app): it has to come back to the chat. */
export const isOAuthStart = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.searchParams.has("client_id") && (u.searchParams.has("redirect_uri") || u.searchParams.has("response_type"));
  } catch { return false; }
};

/** Any https page: a sign-in pop-up, or a server redirect, may go anywhere its sign-in needs. */
export const isHttps = (url: string) => { try { return new URL(url).protocol === "https:"; } catch { return false; } };

/**
 * Google refuses its own sign-in inside an app's built-in browser ("Couldn't sign you in — This browser or app may not
 * be secure", accounts.google.com/…/signin/rejected). That is Google's rule and we leave it alone: the panel shows
 * what to do instead (sign in with email, or open the chat in the browser).
 */
export const isGoogleRejected = (url: string) => {
  try { const u = new URL(url); return u.hostname === "accounts.google.com" && /\/signin\/rejected\b/.test(u.pathname); } catch { return false; }
};

const LABEL: Record<string, string> = { chatgpt: "ChatGPT", claude: "Claude", gemini: "Gemini", perplexity: "Perplexity", mistral: "Mistral" };

/** The page the panel shows instead of Google's refusal. `back` is the chat's start page (a link that stays in the panel). */
export function googleBlockedPage(key: string, back: string): string {
  const name = LABEL[key] ?? "this chat";
  const steps = key === "gemini"
    ? `<p>Gemini only signs in with a Google account, so it can't be signed in here. Press <b>Open in browser</b> on the bar above to use Gemini in your browser.</p>`
    : `<ol><li>Press <b>Back to sign in</b>.</li><li>Choose <b>Continue with email</b> (not Google) and type the same Gmail address.</li>
       <li>${name} sends a code to that email, or asks for a password. Type it here and you stay signed in.</li></ol>
       <p class="soft">Or press <b>Open in browser</b> on the bar above to use ${name} in your browser.</p>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Sign in with email</title><style>
    body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1d2433;margin:0;padding:28px 24px;max-width:520px}
    h1{font-size:17px;margin:0 0 10px}p,li{margin:6px 0}.soft{color:#5b6478}
    a.btn{display:inline-block;margin-top:14px;background:#1f5eff;color:#fff;border-radius:8px;padding:8px 14px;text-decoration:none;font-weight:600}
  </style></head><body><h1>Google doesn't allow its sign-in inside apps</h1>
  <p class="soft">Google stops "Sign in with Google" in any app's built-in browser, for your account's safety. Nothing is wrong with your account.</p>
  ${steps}${key === "gemini" ? "" : `<a class="btn" href="${back}">Back to sign in</a>`}</body></html>`;
  return "data:text/html;charset=utf-8," + encodeURIComponent(html);
}

/** Each chat site's own domains: a sign-in link pasted for that chat must be on one of them. */
const CHAT_DOMAINS: Record<string, string[]> = {
  chatgpt: ["chatgpt.com", "openai.com"], claude: ["claude.ai", "claude.com", "anthropic.com"], gemini: ["gemini.google.com", "google.com"],
  perplexity: ["perplexity.ai"], mistral: ["mistral.ai"],
};

/**
 * A sign-in link copied from the email a chat site sent (Claude's "click the link sent to …"): the https address
 * on that chat's own domains, or null. Only the link itself is taken: surrounding text and spaces are dropped.
 */
export function chatLink(key: string, text: string): string | null {
  const m = /https:\/\/[^\s<>"']+/.exec(text.trim());
  if (!m) return null;
  try {
    const u = new URL(m[0]);
    return u.protocol === "https:" && !u.username && !u.password && (CHAT_DOMAINS[key] ?? []).some((d) => under(u.hostname, d)) ? u.href : null;
  } catch { return null; }
}

/** A web address for the panel's log: site and path only. The query and #fragment are dropped (sign-in tokens live there). */
export const safeUrl = (url: string) => {
  try { const u = new URL(url); return u.protocol === "data:" ? "(panel page)" : `${u.protocol}//${u.host}${u.pathname}`; } catch { return "(not a web address)"; }
};

/** The page the panel shows when the chat site didn't load or its page stopped, instead of a white box. */
export function loadFailedPage(key: string, back: string, reason: string): string {
  const name = LABEL[key] ?? "The chat";
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(name)} didn't load</title><style>
    body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1d2433;margin:0;padding:28px 24px;max-width:520px}
    h1{font-size:17px;margin:0 0 10px}p{margin:6px 0}.soft{color:#5b6478}
    a.btn{display:inline-block;margin-top:14px;background:#1f5eff;color:#fff;border-radius:8px;padding:8px 14px;text-decoration:none;font-weight:600}
  </style></head><body><h1>${esc(name)} didn't load</h1>
  <p>Check the internet connection, then press <b>Reload</b>.</p>
  <p class="soft">Reason: ${esc(reason)}. If it keeps happening, send ai-panel.log from Help › Open logs folder.</p>
  <a class="btn" href="${esc(back)}">Reload</a></body></html>`;
  return "data:text/html;charset=utf-8," + encodeURIComponent(html);
}

/** Browsers that can open a page as a bare app-style window (no tabs, no bookmarks): `--app=<url>`. */
export const canAppWindow = (name: string) => /chrome|chromium|edge|brave|vivaldi|opera/i.test(name);
/** The command-line flags that open `url` as a bare window on the right half of `area` (the screen's usable part). */
export function appWindowArgs(url: string, area: { x: number; y: number; width: number; height: number }): string[] {
  const w = Math.max(420, Math.round(area.width / 2));
  return [`--app=${url}`, `--window-size=${w},${Math.round(area.height)}`, `--window-position=${Math.round(area.x + area.width - w)},${Math.round(area.y)}`];
}
