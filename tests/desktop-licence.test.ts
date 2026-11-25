import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { signLicence, type LicencePayload } from "@/lib/licence/licence";

/** The desktop app's local server reads its standing from the licence file (docs/19 §6). */
const day = 86400_000;
describe("desktop licence standing", () => {
  it("valid → grace → read-only, and refuses another PC's or a forged licence", async () => {
    const { publicKey, privateKey } = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
    const priv = b64(await crypto.subtle.exportKey("pkcs8", privateKey));
    const dir = mkdtempSync(path.join(os.tmpdir(), "bo-lic-"));
    const file = path.join(dir, "licence.txt");
    process.env.DESKTOP_LICENCE_FILE = file;
    process.env.LICENCE_PUBLIC_KEY = b64(await crypto.subtle.exportKey("raw", publicKey));
    process.env.DESKTOP_MACHINE_HASH = "a".repeat(64);
    const base: LicencePayload = { v: 1, lid: 1, bid: 1, business: "Shop", did: 1, machine: "a".repeat(64), node: "S1", plan: "Desk", setups: ["offline_hub"], features: { maxUsers: 3 }, status: "active", issuedAt: new Date().toISOString(), renewBy: new Date(Date.now() + 10 * day).toISOString(), graceUntil: new Date(Date.now() + 25 * day).toISOString(), updatesUntil: null };
    // each case writes a new file; mtime must change for the cached reader to notice
    let tick = 0;
    const write = async (p: LicencePayload | string) => { writeFileSync(file, typeof p === "string" ? p : await signLicence(p, priv)); const t = new Date(Date.now() + ++tick * 1000); (await import("node:fs")).utimesSync(file, t, t); };
    const { desktopLicenceSub } = await import("@/lib/desktop/licence-state");
    try {
      await write(base);
      expect(await desktopLicenceSub()).toMatchObject({ state: "active", readOnly: false, planName: "Desk", features: { maxUsers: 3 } });
      await write({ ...base, renewBy: new Date(Date.now() - day).toISOString() });
      expect(await desktopLicenceSub()).toMatchObject({ state: "past_due", readOnly: false });
      await write({ ...base, renewBy: new Date(Date.now() - 20 * day).toISOString(), graceUntil: new Date(Date.now() - day).toISOString() });
      expect(await desktopLicenceSub()).toMatchObject({ state: "expired", readOnly: true });
      await write({ ...base, status: "revoked" });
      expect(await desktopLicenceSub()).toMatchObject({ state: "suspended", readOnly: true });
      await write({ ...base, machine: "b".repeat(64) }); // another PC's licence
      expect((await desktopLicenceSub())?.readOnly).toBe(true);
      await write("not.a-licence");
      expect((await desktopLicenceSub())?.readOnly).toBe(true);
      // clock tricks: set back more than a day behind the latest time seen → read-only until it is right again
      await write(base);
      expect((await desktopLicenceSub())?.readOnly).toBe(false);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() - 3 * day);
      expect(await desktopLicenceSub()).toMatchObject({ readOnly: true, licenceStatus: "clock" });
      vi.useRealTimers();
      expect((await desktopLicenceSub())?.readOnly).toBe(false);
      // a clock that was set days ahead and is right again: stuck read-only, until a renewed licence (the website's
      // own time) shows where "now" really is — and the old licence can't be shown again to undo that
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 5 * day);
      expect((await desktopLicenceSub())?.readOnly).toBe(false);
      vi.useRealTimers();
      expect(await desktopLicenceSub()).toMatchObject({ readOnly: true, licenceStatus: "clock" });
      await write({ ...base, lid: 2, issuedAt: new Date().toISOString() }); // renewed just now
      expect((await desktopLicenceSub())?.readOnly).toBe(false);
      await write(base); // the earlier licence, with the clock set back again
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() - 3 * day);
      expect(await desktopLicenceSub()).toMatchObject({ readOnly: true, licenceStatus: "clock" });
      vi.useRealTimers();
      await write({ ...base, issuedAt: new Date(Date.now() + 3 * day).toISOString() }); // a licence "from the future"
      expect(await desktopLicenceSub()).toMatchObject({ readOnly: true, licenceStatus: "clock" });
      rmSync(file);
      expect((await desktopLicenceSub())?.readOnly).toBe(true); // missing file = read-only
      delete process.env.DESKTOP_LICENCE_FILE;
      expect(await desktopLicenceSub()).toBeNull(); // development bypass: not managed by a licence
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
