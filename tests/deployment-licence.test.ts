import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { DEFAULT_MAX_BUSINESSES, PLATFORM_PUBLIC_KEY, companyLimit, hostMatches, signDeploymentLicence, verifyDeploymentLicence } from "@/lib/platform/deployment";

/** The deployment licence (docs/19 §12): an installation holds one company unless our signed licence says more. */
describe("deployment licence", () => {
  it("defaults to one company, honours a signed limit, refuses forged or foreign licences", async () => {
    const { publicKey, privateKey } = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
    const priv = b64(await crypto.subtle.exportKey("pkcs8", privateKey)), pub = b64(await crypto.subtle.exportKey("raw", publicKey));

    // no licence → one company
    expect(await companyLimit("erp.example.com", undefined)).toEqual({ max: DEFAULT_MAX_BUSINESSES, issuedTo: null, source: "default" });
    expect(DEFAULT_MAX_BUSINESSES).toBe(1);

    const three = await signDeploymentLicence({ issuedTo: "Rahman Stores", maxBusinesses: 3, domain: "rahman.example.com" }, priv);
    expect(await verifyDeploymentLicence(three, pub)).toMatchObject({ issuedTo: "Rahman Stores", maxBusinesses: 3 });
    // our built-in public key did not sign it → not trusted (the real check uses PLATFORM_PUBLIC_KEY)
    expect(await verifyDeploymentLicence(three)).toBeNull();
    expect(await companyLimit("erp.rahman.example.com", three)).toMatchObject({ max: 1, source: "default" });

    // a raised number in an edited licence breaks the signature
    const [body, sig] = three.split(".");
    const edited = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), maxBusinesses: 99 })).toString("base64url");
    expect(await verifyDeploymentLicence(`${edited}.${sig}`, pub)).toBeNull();
    expect(await verifyDeploymentLicence("garbage", pub)).toBeNull();

    // the domain: the site itself and its subdomains, not another domain
    expect(hostMatches("rahman.example.com", "rahman.example.com")).toBe(true);
    expect(hostMatches("rahman.example.com", "erp.rahman.example.com:443")).toBe(true);
    expect(hostMatches("rahman.example.com", "evilrahman.example.com")).toBe(false);
    expect(hostMatches(null, "anything.com")).toBe(true);
  });

  it("uses the same public key as the desktop app, and the CLI signs licences it accepts", async () => {
    expect(JSON.parse(readFileSync("desktop/app.json", "utf8")).licencePublicKey).toBe(PLATFORM_PUBLIC_KEY);
    const { publicKey, privateKey } = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
    const token = execFileSync("node", ["scripts/deployment-licence.mjs", "--to", "Quikpair", "--unlimited"], { env: { ...process.env, LICENCE_PRIVATE_KEY: b64(await crypto.subtle.exportKey("pkcs8", privateKey)) } }).toString().trim();
    expect(await verifyDeploymentLicence(token, b64(await crypto.subtle.exportKey("raw", publicKey)))).toMatchObject({ issuedTo: "Quikpair", maxBusinesses: null, domain: null });
  });
});

// `pnpm dev` on this computer: no company limit; a production build on localhost still needs its licence
describe("local development", () => {
  it("has no company limit on localhost in development", async () => {
    for (const h of ["localhost:3000", "127.0.0.1:3001", "[::1]:3000", "erp.localhost"])
      expect(await companyLimit(h, undefined, true)).toEqual({ max: null, issuedTo: "local development", source: "dev" });
  });
  it("keeps the limit for any other host in development, and for localhost in production", async () => {
    expect(await companyLimit("erp.example.com", undefined, true)).toMatchObject({ max: DEFAULT_MAX_BUSINESSES, source: "default" });
    expect(await companyLimit("localhost:3000", undefined, false)).toMatchObject({ max: DEFAULT_MAX_BUSINESSES, source: "default" });
  });
});
