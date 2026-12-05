/**
 * docs/18 §7h — how a device on the shop Wi-Fi tells the shop PC (hub) who it is. No Node APIs: the proxy uses it too.
 * - the desktop app (a counter PC): headers X-Bo-Device: <key>.<secret>, X-Bo-Device-Name, X-Bo-Device-Kind, X-Bo-App
 * - the Android app: its user agent ends in "BoDevice/<key>.<secret> BoName/<url-encoded name>" (a WebView can't add
 *   headers to every request, but it sends its user agent on all of them)
 * - any other browser (TV, phone): the `bo_dev` cookie, made by the shop PC on its first visit
 * The key is the device's id; the secret proves it (the shop PC keeps only its sha256). The key survives the shop PC
 * moving to a new address for the apps; a browser's cookie belongs to the address, so a browser shows up as new then.
 */
export const DEVICE_HEADER = "x-bo-device";
export const DEVICE_NAME_HEADER = "x-bo-device-name";
export const DEVICE_KIND_HEADER = "x-bo-device-kind";
export const DEVICE_APP_HEADER = "x-bo-app";
export const DEVICE_COOKIE = "bo_dev";
const CRED = /^([A-Za-z0-9]{16,40})\.([A-Za-z0-9]{24,64})$/;

export type DeviceVia = "desktop" | "android" | "cookie";
export type DeviceCred = { key: string; secret: string; via: DeviceVia; name: string | null; kind: "pc" | "tablet" | "browser"; app: string | null };

const clean = (v: string | null | undefined, n = 60) => (v ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, n) || null;

/** Who the request says it is (unchecked: the shop PC checks the secret). */
export function deviceCred(h: Headers, cookie: string | null | undefined): DeviceCred | null {
  const hd = CRED.exec(h.get(DEVICE_HEADER) ?? "");
  if (hd) {
    const kind = h.get(DEVICE_KIND_HEADER) === "tablet" ? "tablet" : "pc";
    return { key: hd[1]!, secret: hd[2]!, via: "desktop", name: clean(h.get(DEVICE_NAME_HEADER)), kind, app: clean(h.get(DEVICE_APP_HEADER), 20) };
  }
  const ua = h.get("user-agent") ?? "";
  const am = /BoDevice\/([A-Za-z0-9]{16,40})\.([A-Za-z0-9]{24,64})/.exec(ua);
  if (am) {
    let name: string | null = null;
    try { name = clean(decodeURIComponent(/BoName\/(\S+)/.exec(ua)?.[1] ?? "")); } catch { /* bad encoding: no name */ }
    return { key: am[1]!, secret: am[2]!, via: "android", name, kind: "tablet", app: clean(/BillingOrdersTablet\/(\S+)/.exec(ua)?.[1], 20) };
  }
  const ck = CRED.exec(cookie ?? "");
  if (ck) return { key: ck[1]!, secret: ck[2]!, via: "cookie", name: null, kind: "browser", app: null };
  return null;
}

const ALNUM = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** A fresh id + secret for a browser's cookie (or a shell that has none yet). */
export function newCred(): string {
  const pick = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => ALNUM[b % ALNUM.length]).join("");
  return `${pick(20)}.${pick(32)}`;
}

/** The short code the waiting device and the shop PC's Devices list both show ("K7-Q4"), so the owner approves the right one. */
export function approvalCode(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  const c = Array.from({ length: 4 }, (_, i) => ALNUM[(h >>> (i * 5)) & 31]).join("");
  return `${c.slice(0, 2)}-${c.slice(2)}`;
}

/** What the shop PC answers about a device. */
export type GateAnswer = { status: "self" | "active" | "pending" | "off" | "mismatch"; code?: string; reason?: string | null; pc?: string; name?: string };

export const isLoopback = (ip: string) => ip === "::1" || ip === "127.0.0.1" || ip.startsWith("127.") || ip === "::ffff:127.0.0.1" || ip === "localhost";
/**
 * The address the request really came from: x-bo-peer, set from the socket by the desktop server's entry
 * (scripts/desktop-entry.cjs), which overwrites anything a device sends. "" when the server wasn't started that way.
 */
export const clientIp = (h: Headers) => (h.get("x-bo-peer") ?? "").trim().replace(/^::ffff:/, "");
