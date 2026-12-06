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

/** A chat site or a sign-in page it sends you to: stays in the panel. */
export const inside = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (INSIDE.some((d) => under(u.hostname, d)) || GOOGLE_COUNTRY.test(u.hostname));
  } catch { return false; }
};

/** Any https page: a sign-in pop-up, or a server redirect, may go anywhere its sign-in needs. */
export const isHttps = (url: string) => { try { return new URL(url).protocol === "https:"; } catch { return false; } };
