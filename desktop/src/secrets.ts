import { app, safeStorage } from "electron";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";

/**
 * Per-install secrets, generated on first run and kept encrypted with the OS keychain (Electron safeStorage: Windows
 * DPAPI / macOS Keychain): the local database password, the app server's signing secret (session cookies, file links,
 * live topics), the job-runner secret and the key the app server encrypts stored secrets with (DB_CRED_KEY: a ZATCA
 * device's private key and CSID secrets). Nothing here ever leaves this PC.
 *
 * `credKey` is added to an older install's file on its first start after the update, and never changes after that:
 * what it encrypted (the ZATCA devices set up on this PC) can only be read with it.
 */
export type Secrets = { dbPassword: string; appSecret: string; jobSecret: string; credKey: string };

const file = () => path.join(app.getPath("userData"), "secrets.bin");
const credKey = () => randomBytes(32).toString("base64");
const fresh = (): Secrets => ({ dbPassword: randomBytes(24).toString("hex"), appSecret: randomBytes(32).toString("hex"), jobSecret: randomBytes(24).toString("hex"), credKey: credKey() });

function save(s: Secrets) {
  const enc = safeStorage.isEncryptionAvailable();
  mkdirSync(path.dirname(file()), { recursive: true });
  writeFileSync(file(), enc ? safeStorage.encryptString(JSON.stringify(s)) : JSON.stringify(s), { mode: 0o600 });
}

export function loadSecrets(): Secrets {
  if (existsSync(file())) {
    const raw = readFileSync(file());
    const text = raw.subarray(0, 1).toString() === "{" ? raw.toString("utf8") : safeStorage.decryptString(raw);
    const s = JSON.parse(text) as Partial<Secrets> & Omit<Secrets, "credKey">;
    if (s.credKey) return s as Secrets;
    // an install from before credKey: add it once and keep it
    const withKey = { ...s, credKey: credKey() };
    save(withKey);
    return withKey;
  }
  const s = fresh();
  save(s);
  return s;
}
