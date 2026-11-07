import { app, safeStorage } from "electron";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const directFile = () => path.join(dir(), "direct.bin");

/**
 * Setup D (docs/24 §2.2): the login to the business's own database this PC works on, from activation / renewal.
 * Kept encrypted with the OS keychain (safeStorage); never shown, logged or written anywhere else.
 */
export function saveDirect(url: string | null) {
  if (!url) { rmSync(directFile(), { force: true }); return; }
  if (!safeStorage.isEncryptionAvailable()) throw new Error("this PC can't store the database login safely (no OS keychain)");
  mkdirSync(dir(), { recursive: true });
  writeFileSync(directFile(), safeStorage.encryptString(url), { mode: 0o600 });
}
export function readDirect(): string | null {
  if (!existsSync(directFile())) return null;
  try { return safeStorage.decryptString(readFileSync(directFile())); } catch { return null; }
}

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

type Result = { ok: true; licence: string; token?: string; nodeCode?: string; business?: string; db?: string | null } | { ok: false; error: string };
async function call(appUrl: string, pathName: string, body: unknown, bearer?: string): Promise<Result> {
  try {
    const r = await fetch(new URL(pathName, appUrl), { method: "POST", headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    return (await r.json()) as Result;
  } catch { return { ok: false, error: "Can't reach the server — check the internet connection and try again" }; }
}

/** Activate this PC: { method: "login", email, password } or { method: "key", key }. Saves token + licence on success. */
export async function activate(appUrl: string, input: { method: "login"; email: string; password: string } | { method: "key"; key: string }): Promise<Result> {
  const r = await call(appUrl, "/api/licence/activate", { ...input, machineHash: await machineHash(), name: os.hostname().slice(0, 80), platform: process.platform, appVersion: app.getVersion() });
  if (r.ok && r.token) {
    saveActivation(r.licence, r.token);
    try { saveDirect(r.db ?? null); } catch (e) { return { ok: false, error: (e as Error).message }; }
  }
  return r;
}

/** Renew in the background; quiet when offline (the licence's grace days cover that). */
export async function renew(appUrl: string): Promise<boolean> {
  const token = readToken();
  if (!token) return false;
  const r = await call(appUrl, "/api/licence/renew", { appVersion: app.getVersion() }, token);
  if (r.ok) {
    saveLicence(r.licence);
    // setup D: a changed database login reaches this PC here (an absent one is left as it is)
    if (r.db) { try { saveDirect(r.db); } catch { /* keeps the one it has */ } }
    return true;
  }
  return false;
}

// ---- offline activation (docs/19 §4.3): no internet on this PC ----
const pendingFile = () => path.join(dir(), "offline-request.json");
const b64u = (s: string) => Buffer.from(s, "utf8").toString("base64url");

const PENDING_DAYS = 30;
function readPending(): { n: string; at: number } | null {
  try {
    const p = JSON.parse(readFileSync(pendingFile(), "utf8")) as { n?: unknown; at?: unknown };
    return typeof p.n === "string" && /^[0-9a-f]{8,32}$/.test(p.n) && typeof p.at === "number" ? { n: p.n, at: p.at } : null;
  } catch { return null; }
}

/**
 * The PC code to send to us: this PC's id + a one-time number, kept here until the matching activation code comes.
 * The same code is shown again after the app is closed and reopened (the reply often takes hours), for 30 days.
 */
export async function pcCode(): Promise<string> {
  const kept = readPending();
  const n = kept && Date.now() - kept.at < PENDING_DAYS * 86400_000 ? kept.n : randomBytes(6).toString("hex");
  mkdirSync(dir(), { recursive: true });
  if (n !== kept?.n) writeFileSync(pendingFile(), JSON.stringify({ n, at: Date.now() }));
  return `BOPC-${b64u(JSON.stringify({ v: 1, m: await machineHash(), n, h: os.hostname().slice(0, 40), p: process.platform, a: app.getVersion() }))}`;
}

/** Paste-in of the activation code (BOACT-…): it must answer this PC's latest PC code and carry a licence for this PC. */
export async function activateWithCode(code: string, publicKeyB64: string): Promise<Result> {
  let c: { v?: number; n?: string; l?: string; t?: string };
  try { c = JSON.parse(Buffer.from(code.replace(/\s+/g, "").replace(/^BOACT-/i, ""), "base64url").toString("utf8")); }
  catch { return { ok: false, error: "That isn't an activation code — paste the whole code, starting BOACT-" }; }
  const pending = readPending();
  if (!c.l || !c.t || c.v !== 1) return { ok: false, error: "That activation code is incomplete — paste it again" };
  if (!pending || pending.n !== c.n) return { ok: false, error: "That code was made for a different PC code — send the PC code shown now and use the code you get back" };
  const lic = await verify(c.l, publicKeyB64);
  if (!lic || lic.machine !== (await machineHash())) return { ok: false, error: "That activation code is not for this PC" };
  saveActivation(c.l, c.t);
  rmSync(pendingFile(), { force: true });
  return { ok: true, licence: c.l, nodeCode: lic.node ?? undefined, business: lic.business };
}
