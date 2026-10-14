import { describe, it, expect } from "vitest";
import { hashSecret, verifySecret, issueSessionToken, readSessionToken, SESSION_HOURS } from "@/lib/desktop/local-auth";

/** Desktop logins (docs/18 §8): scrypt hashes and the signed session cookie. */
describe("desktop local auth", () => {
  it("hashes are salted and verify only the right secret", async () => {
    const a = await hashSecret("counter-pass-1"), b = await hashSecret("counter-pass-1");
    expect(a).not.toBe(b);
    expect(a.startsWith("scrypt$")).toBe(true);
    expect(await verifySecret("counter-pass-1", a)).toBe(true);
    expect(await verifySecret("counter-pass-2", a)).toBe(false);
    expect(await verifySecret("1234", null)).toBe(false);
    expect(await verifySecret("1234", "bcrypt$whatever")).toBe(false);
  });
  it("session tokens carry the login, expire, and can't be forged", async () => {
    const id = "6f1c2a7e-0000-4000-8000-000000000001";
    const now = Date.now();
    const t = await issueSessionToken(id, now);
    expect(await readSessionToken(t, now)).toBe(id);
    expect(await readSessionToken(t, now + SESSION_HOURS * 3600_000 + 1)).toBeNull();
    const [, exp, mac] = t.split(".");
    expect(await readSessionToken(`6f1c2a7e-0000-4000-8000-000000000002.${exp}.${mac}`, now)).toBeNull(); // other user
    expect(await readSessionToken(`${id}.${Number(exp) + 3600_000}.${mac}`, now)).toBeNull();             // stretched expiry
    expect(await readSessionToken(undefined)).toBeNull();
  });
});
