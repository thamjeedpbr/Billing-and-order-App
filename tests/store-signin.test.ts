import { describe, it, expect } from "vitest";
import { checkAddress, checkEmail, checkName, looksLikeCustomerToken, maskPhone, newOtpCode, CUSTOMER_TOKEN_PREFIX } from "../src/lib/store/signin";
import { newToken } from "../src/lib/mcp/tokens";

/** docs/27 §6 — the shop-front sign-in's pure rules. */
describe("store sign-in rules", () => {
  it("codes are six digits, every digit possible", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const c = newOtpCode();
      expect(c).toMatch(/^\d{6}$/);
      for (const d of c) seen.add(d);
    }
    expect(seen.size).toBe(10);
  });
  it("masks the number, keeping the country code and the last four digits", () => {
    expect(maskPhone("+919876543210", "91")).toBe("+91 ••••••3210");
    expect(maskPhone("+971501234567", "91")).toBe("+971 •••••4567"); // a foreign number keeps its own code
  });
  it("customer tokens look like customer tokens", () => {
    expect(looksLikeCustomerToken(newToken(CUSTOMER_TOKEN_PREFIX))).toBe(true);
    expect(looksLikeCustomerToken(newToken("bo_pat_"))).toBe(false);
  });
  it("names and emails", () => {
    expect(checkName("  Ravi   Kumar ")).toEqual({ ok: true, value: "Ravi Kumar" });
    expect(checkName("123").ok).toBe(false);
    expect(checkName("").ok).toBe(false);
    expect(checkName("x".repeat(81)).ok).toBe(false);
    expect(checkEmail("")).toEqual({ ok: true, value: null });
    expect(checkEmail("A@B.co")).toEqual({ ok: true, value: "a@b.co" });
    expect(checkEmail("a@b").ok).toBe(false);
  });
  it("addresses: line 1 needed, a pin is both numbers or neither, 0,0 refused", () => {
    expect(checkAddress({ line1: "Flat 4B" })).toEqual({ ok: true, value: { line1: "Flat 4B", label: "Home", latitude: null, longitude: null, isDefault: false } });
    expect(checkAddress({}).ok).toBe(false);
    expect(checkAddress({ line1: "A", latitude: 9.93 }).ok).toBe(false);
    expect(checkAddress({ line1: "A", latitude: 0, longitude: 0 }).ok).toBe(false);
    expect(checkAddress({ line1: "A", latitude: 91, longitude: 0 }).ok).toBe(false);
    expect(checkAddress({ line1: "A", latitude: "9.93123456", longitude: 76.2 })).toMatchObject({ ok: true, value: { latitude: "9.9312346", longitude: "76.2000000" } });
    expect(checkAddress({ line1: "A", zipCode: "68/2001" }).ok).toBe(false);
    expect(checkAddress({ line1: "A", isDefault: "yes" }).ok).toBe(false);
    // PATCH: only what is sent
    expect(checkAddress({ landmark: "Church" }, true)).toEqual({ ok: true, value: { landmark: "Church" } });
    expect(checkAddress({ line1: "" }, true).ok).toBe(false);
    expect(checkAddress({ latitude: null, longitude: null }, true)).toEqual({ ok: true, value: { latitude: null, longitude: null } });
  });
});
