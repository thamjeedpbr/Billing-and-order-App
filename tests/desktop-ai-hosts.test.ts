import { describe, expect, it } from "vitest";
import { chatLink, googleBlockedPage, inside, isGoogleRejected, isHttps, isOAuthStart, loadFailedPage, safeUrl } from "../desktop/src/ai-hosts";

describe("desktop AI panel: pages kept inside the panel", () => {
  it("keeps the chat sites and their sign-in pages", () => {
    for (const u of [
      "https://chatgpt.com/", "https://auth.openai.com/log-in", "https://claude.ai/login", "https://gemini.google.com/app",
      "https://accounts.google.com/ServiceLogin", "https://appleid.apple.com/auth", "https://login.live.com/",
    ]) expect(inside(u), u).toBe(true);
  });
  it("keeps Google's cookie hops (youtube, country domains) so sign-in finishes in the panel", () => {
    for (const u of [
      "https://accounts.youtube.com/accounts/SetSID", "https://accounts.google.co.in/accounts/SetSID",
      "https://www.google.com.sa/", "https://accounts.google.ae/accounts/SetSID", "https://www.google.de/",
    ]) expect(inside(u), u).toBe(true);
  });
  it("sends other sites to the user's browser", () => {
    for (const u of [
      "https://example.com/", "http://chatgpt.com/", "https://google.com.evil.io/", "https://notgoogle.co.in/",
      "https://wikipedia.org/wiki/Google", "javascript:alert(1)", "not a url",
    ]) expect(inside(u), u).toBe(false);
  });
  it("isHttps", () => {
    expect(isHttps("https://x.io/")).toBe(true);
    expect(isHttps("http://x.io/")).toBe(false);
    expect(isHttps("file:///etc/passwd")).toBe(false);
  });

  it("spots Google's 'This browser or app may not be secure' page", () => {
    expect(isGoogleRejected("https://accounts.google.com/v3/signin/rejected?app_domain=x")).toBe(true);
    expect(isGoogleRejected("https://accounts.google.com/signin/rejected")).toBe(true);
    expect(isGoogleRejected("https://accounts.google.com/v3/signin/identifier")).toBe(false);
    expect(isGoogleRejected("https://evil.io/v3/signin/rejected")).toBe(false);
  });
  it("the replacement page sends ChatGPT / Claude users to email sign-in, Gemini users to the browser", () => {
    const chat = decodeURIComponent(googleBlockedPage("chatgpt", "https://chatgpt.com/"));
    expect(chat).toContain("Continue with email");
    expect(chat).toContain('href="https://chatgpt.com/"');
    const gem = decodeURIComponent(googleBlockedPage("gemini", "https://gemini.google.com/app"));
    expect(gem).toContain("Open in browser");
    expect(gem).not.toContain("Back to sign in");
  });

  it("keeps the app's own website (connecting Quikpair from a chat site) when it is given", () => {
    expect(inside("https://erp.quikpair.com/login")).toBe(false);
    expect(inside("https://erp.quikpair.com/login", ["erp.quikpair.com"])).toBe(true);
    expect(inside("https://evil.erp.quikpair.com.io/", ["erp.quikpair.com"])).toBe(false);
  });
  it("spots the first page of an OAuth sign-in", () => {
    expect(isOAuthStart("https://erp.quikpair.com/oauth/authorize?client_id=a&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb&response_type=code")).toBe(true);
    expect(isOAuthStart("https://x.io/authorize?client_id=a&response_type=code")).toBe(true);
    expect(isOAuthStart("https://example.com/?client_id=a")).toBe(false);
    expect(isOAuthStart("http://x.io/authorize?client_id=a&redirect_uri=b")).toBe(false);
  });

  it("takes a copied sign-in link only for that chat's own site", () => {
    expect(chatLink("claude", "https://claude.ai/magic-link#abc123")).toBe("https://claude.ai/magic-link#abc123");
    expect(chatLink("claude", "  Click here: https://claude.ai/magic-link#abc \n thanks")).toBe("https://claude.ai/magic-link#abc");
    expect(chatLink("chatgpt", "https://auth.openai.com/log-in?code=1")).toBe("https://auth.openai.com/log-in?code=1");
    expect(chatLink("claude", "https://chatgpt.com/x")).toBeNull();
    expect(chatLink("claude", "https://claude.ai.evil.io/magic-link")).toBeNull();
    expect(chatLink("claude", "http://claude.ai/magic-link")).toBeNull();
    expect(chatLink("claude", "https://user:pw@claude.ai/")).toBeNull();
    expect(chatLink("claude", "some text, no link")).toBeNull();
    expect(chatLink("unknown", "https://claude.ai/")).toBeNull();
  });

  it("logs addresses without sign-in tokens", () => {
    expect(safeUrl("https://claude.ai/magic-link?x=1#SECRET")).toBe("https://claude.ai/magic-link");
    expect(safeUrl("https://auth.openai.com/cb?code=SECRET")).toBe("https://auth.openai.com/cb");
    expect(safeUrl("data:text/html,hello")).toBe("(panel page)");
    expect(safeUrl("nope")).toBe("(not a web address)");
  });
  it("the load-failed page names the chat, the reason (escaped) and reloads the chat", () => {
    const page = decodeURIComponent(loadFailedPage("claude", "https://claude.ai/new", "<b>bad</b> (-105)"));
    expect(page).toContain("Claude didn't load");
    expect(page).toContain("&lt;b&gt;bad&lt;/b&gt;");
    expect(page).toContain('href="https://claude.ai/new"');
  });
});

describe("app window for the AI chat", () => {
  it("only Chromium-style browsers get a bare window", async () => {
    const { canAppWindow } = await import("../desktop/src/ai-hosts");
    for (const n of ["Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium"]) expect(canAppWindow(n)).toBe(true);
    for (const n of ["Firefox", "Safari"]) expect(canAppWindow(n)).toBe(false);
  });
  it("sits on the right half of the usable screen", async () => {
    const { appWindowArgs } = await import("../desktop/src/ai-hosts");
    expect(appWindowArgs("https://chatgpt.com/", { x: 0, y: 25, width: 2000, height: 1100 }))
      .toEqual(["--app=https://chatgpt.com/", "--window-size=1000,1100", "--window-position=1000,25"]);
  });
});
