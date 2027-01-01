import { describe, it, expect, afterEach } from "vitest";
import { assertCanKeepKeys } from "../src/lib/services/zatca";
import { AppError } from "../src/lib/errors";

/** Device setup checks it can store the device's keys before ZATCA registers the device (a desktop once had no DB_CRED_KEY). */
describe("storing a device's keys", () => {
  const was = process.env.DB_CRED_KEY;
  afterEach(() => { if (was == null) delete process.env.DB_CRED_KEY; else process.env.DB_CRED_KEY = was; });

  it("refuses with a clear message, before anything is sent, when the install has no encryption key", async () => {
    delete process.env.DB_CRED_KEY;
    await expect(assertCanKeepKeys()).rejects.toBeInstanceOf(AppError);
    await expect(assertCanKeepKeys()).rejects.toThrow(/encryption key is missing/);
  });

  it("passes with a key", async () => {
    process.env.DB_CRED_KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");
    await expect(assertCanKeepKeys()).resolves.toBeUndefined();
  });
});
