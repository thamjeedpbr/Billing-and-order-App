import { afterEach, describe, expect, it, vi } from "vitest";
import { businessOfPublicToken, linkToken, publicToken, PUBLIC_TOKEN_RE, tokenParts } from "@/lib/db/tenant";
import { publicLinkOrigin } from "@/lib/public-origin";

// Customer links carry their business so they open a business's own database (docs/20 §2).
describe("public link tokens", () => {
  const raw = "01m93e1g8p55pefgvdb5hzzyp1";
  it("adds the business to a token saved without it, keeps one that has it", () => {
    expect(linkToken(5, raw)).toBe(`5-${raw}`);
    expect(linkToken(5, `5-${raw}`)).toBe(`5-${raw}`);
    expect(linkToken(5, publicToken(1, raw))).toBe(`1-${raw}`);
  });
  it("splits a link for the lookup", () => {
    expect(tokenParts(`12-${raw}`)).toEqual({ businessId: 12, rest: raw });
    expect(tokenParts(raw)).toEqual({ businessId: null, rest: raw });
    expect(businessOfPublicToken(`12-${raw}`)).toBe(12);
    expect(PUBLIC_TOKEN_RE.test(`12-${raw}`) && PUBLIC_TOKEN_RE.test(raw)).toBe(true);
  });
});

describe("publicLinkOrigin", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("is the website on the hosted app", () => {
    vi.stubEnv("APP_RUNTIME", ""); vi.stubEnv("APP_URL", "https://erp.quikpair.com/");
    expect(publicLinkOrigin()).toBe("https://erp.quikpair.com");
  });
  it("is the website on a shop PC that syncs, never the PC's own address", () => {
    vi.stubEnv("APP_RUNTIME", "desktop"); vi.stubEnv("APP_URL", ""); vi.stubEnv("DESKTOP_DEVICE_TOKEN", "x"); vi.stubEnv("DESKTOP_APP_URL", "https://erp.example.com");
    expect(publicLinkOrigin()).toBe("https://erp.example.com");
  });
  it("is unknown on a PC that never reaches the website", () => {
    vi.stubEnv("APP_RUNTIME", "desktop"); vi.stubEnv("DESKTOP_DEVICE_TOKEN", ""); vi.stubEnv("DESKTOP_SETUP", "");
    expect(publicLinkOrigin()).toBeNull();
  });
});
