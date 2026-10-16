import { app, safeStorage } from "electron";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

/**
 * This PC's licence (docs/19 §4–6). Activation happens once against the website (/api/licence/activate) — by the
 * business admin's sign-in or an activation key — and returns a device token (kept encrypted with the OS keychain) and a
 * signed licence (licence.txt). The licence is checked here before the local server starts, and by that server on every
 * request (src/lib/auth/session.ts); it is renewed in the background whenever the website can be reached.
 */
const run = promisify(execFile);
const dir = () => app.getPath("userData");
export const licenceFile = () => path.join(dir(), "licence.txt");
const tokenFile = () => path.join(dir(), "device.bin");

/** sha256 of this computer's hardware id — the id itself never leaves the PC. */
export async function machineHash(): Promise<string> {
  let id = "";
  try {
    if (process.platform === "darwin") {
      const { stdout } = await run("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"]);
      id = /"IOPlatformUUID" = "([^"]+)"/.exec(stdout)?.[1] ?? "";
    } else if (process.platform === "win32") {
      const { stdout } = await run("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"]);
      id = /MachineGuid\s+REG_SZ\s+(\S+)/.exec(stdout)?.[1] ?? "";
    } else {
      id = readFileSync("/etc/machine-id", "utf8").trim();
    }
  } catch { /* fall back below */ }
  if (!id) {
    // no hardware id readable: a random id kept with the install (a reinstall then counts as a new PC)
    const f = path.join(dir(), "install-id");
    if (!existsSync(f)) { mkdirSync(dir(), { recursive: true }); writeFileSync(f, randomBytes(16).toString("hex")); }
    id = readFileSync(f, "utf8");
  }
  return createHash("sha256").update(`billing-and-orders:${id}`).digest("hex");
}

export function saveActivation(licence: string, token: string) {
  mkdirSync(dir(), { recursive: true });
  writeFileSync(licenceFile(), licence);
  writeFileSync(tokenFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(token) : Buffer.from(token), { mode: 0o600 });
}
export const saveLicence = (licence: string) => writeFileSync(licenceFile(), licence);
export const readLicence = (): string | null => (existsSync(licenceFile()) ? readFileSync(licenceFile(), "utf8").trim() : null);
export function readToken(): string | null {
  if (!existsSync(tokenFile())) return null;
  const raw = readFileSync(tokenFile());
  try { return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString(); } catch { return null; }
}

// ---- verification (same format as src/lib/licence/licence.ts) ----
export type Licence = { bid: number; business: string; machine: string; node: string | null; plan: string; setups?: string[]; status: string; renewBy: string; graceUntil: string; updatesUntil: string | null };
const unb64u = (s: string) => Uint8Array.from(Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"));

export async function verify(token: string | null, publicKeyB64: string): Promise<Licence | null> {
  if (!token || !publicKeyB64) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  try {
    const key = await crypto.subtle.importKey("raw", Buffer.from(publicKeyB64, "base64"), { name: "Ed25519" }, false, ["verify"]);
    const bytes = unb64u(body);
    if (!(await crypto.subtle.verify({ name: "Ed25519" }, key, unb64u(sig), bytes))) return null;
    return JSON.parse(Buffer.from(bytes).toString("utf8")) as Licence;
  } catch { return null; }
}

/** A licence this PC may use: signed by us and issued to this machine. (Dates decide read-only, in the app server.) */
export async function currentLicence(publicKeyB64: string): Promise<Licence | null> {
  const l = await verify(readLicence(), publicKeyB64);
  return l && l.machine === (await machineHash()) ? l : null;
}

type Result = { ok: true; licence: string; token?: string; nodeCode?: string; business?: string } | { ok: false; error: string };
async function call(appUrl: string, pathName: string, body: unknown, bearer?: string): Promise<Result> {
  try {
    const r = await fetch(new URL(pathName, appUrl), { method: "POST", headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    return (await r.json()) as Result;
  } catch { return { ok: false, error: "Can't reach the server — check the internet connection and try again" }; }
}

/** Activate this PC: { method: "login", email, password } or { method: "key", key }. Saves token + licence on success. */
export async function activate(appUrl: string, input: { method: "login"; email: string; password: string } | { method: "key"; key: string }): Promise<Result> {
  const r = await call(appUrl, "/api/licence/activate", { ...input, machineHash: await machineHash(), name: os.hostname().slice(0, 80), platform: process.platform, appVersion: app.getVersion() });
  if (r.ok && r.token) saveActivation(r.licence, r.token);
  return r;
}

/** Renew in the background; quiet when offline (the licence's grace days cover that). */
export async function renew(appUrl: string): Promise<boolean> {
  const token = readToken();
  if (!token) return false;
  const r = await call(appUrl, "/api/licence/renew", { appVersion: app.getVersion() }, token);
  if (r.ok) { saveLicence(r.licence); return true; }
  return false;
}
