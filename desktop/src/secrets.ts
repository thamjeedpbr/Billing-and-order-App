import { app, safeStorage } from "electron";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";

/**
 * Per-install secrets, generated on first run and kept encrypted with the OS keychain (Electron safeStorage: Windows
 * DPAPI / macOS Keychain): the local database password, the app server's signing secret (session cookies, file links,
 * live topics) and the job-runner secret. Nothing here ever leaves this PC.
 */
export type Secrets = { dbPassword: string; appSecret: string; jobSecret: string };

const file = () => path.join(app.getPath("userData"), "secrets.bin");
const fresh = (): Secrets => ({ dbPassword: randomBytes(24).toString("hex"), appSecret: randomBytes(32).toString("hex"), jobSecret: randomBytes(24).toString("hex") });

export function loadSecrets(): Secrets {
  const enc = safeStorage.isEncryptionAvailable();
  if (existsSync(file())) {
    const raw = readFileSync(file());
    const text = raw.subarray(0, 1).toString() === "{" ? raw.toString("utf8") : safeStorage.decryptString(raw);
    return JSON.parse(text) as Secrets;
  }
  const s = fresh();
  mkdirSync(path.dirname(file()), { recursive: true });
  writeFileSync(file(), enc ? safeStorage.encryptString(JSON.stringify(s)) : JSON.stringify(s), { mode: 0o600 });
  return s;
}
