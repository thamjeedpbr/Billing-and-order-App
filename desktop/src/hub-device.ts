import { app, safeStorage, session } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomInt } from "node:crypto";
import os from "node:os";
import path from "node:path";

/**
 * This PC as a device of a shop PC (docs/18 §7h): a counter ("client" mode), or a website counter that falls back to the
 * shop PC. Every request to a shop PC carries this PC's id + secret (X-Bo-Device), its name and the app version, so the
 * shop PC's owner sees "COUNTER-3" on Settings › Shop PC › Devices and can turn it off. The id is made once and kept
 * (encrypted with the OS keychain, like secrets.ts); it is the same for every shop PC and survives a new address.
 */
type Cred = { key: string; secret: string };
const ALNUM = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const pick = (n: number) => Array.from({ length: n }, () => ALNUM[randomInt(ALNUM.length)]).join("");
const file = () => path.join(app.getPath("userData"), "hub-device.bin");

let cred: Cred | null = null;
function load(): Cred {
  if (cred) return cred;
  try {
    if (existsSync(file())) {
      const raw = readFileSync(file());
      const c = JSON.parse(raw.subarray(0, 1).toString() === "{" ? raw.toString("utf8") : safeStorage.decryptString(raw)) as Cred;
      if (/^[A-Za-z0-9]{16,40}$/.test(c.key) && /^[A-Za-z0-9]{24,64}$/.test(c.secret)) return (cred = c);
    }
  } catch { /* unreadable: make a new one (the shop PC shows it as a new device) */ }
  const c = { key: pick(20), secret: pick(32) };
  mkdirSync(path.dirname(file()), { recursive: true });
  const text = JSON.stringify(c);
  writeFileSync(file(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : text, { mode: 0o600 });
  return (cred = c);
}

/** The name the shop PC lists this PC under at first (the owner can rename it there). */
const pcName = () => os.hostname().replace(/\.local$/i, "").replace(/[^\x20-\x7e]/g, "").slice(0, 40) || "PC";

/** Add this PC's id to every request to a shop PC (`isShopPc`: is this URL one of them right now?). */
export function sendDeviceId(isShopPc: (url: string) => boolean) {
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ["http://*/*"] }, (d, cb) => {
    if (!isShopPc(d.url)) return cb({ requestHeaders: d.requestHeaders });
    const c = load();
    cb({ requestHeaders: { ...d.requestHeaders, "X-Bo-Device": `${c.key}.${c.secret}`, "X-Bo-Device-Name": pcName(), "X-Bo-Device-Kind": "pc", "X-Bo-App": app.getVersion() } });
  });
}
