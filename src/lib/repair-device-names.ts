/**
 * Device names for Repairs › Repair prices › "Add devices from online" (modules/repair.md §Repair prices). Pure: used by
 * the app when it reads Google's list and by `scripts/device-list/build.ts`, which makes `src/data/repair-devices.json`.
 */
export const PLAY_LIST_URL = "https://storage.googleapis.com/play_public/supported_devices.csv";
export const DEVICE_KINDS = ["phone", "tablet", "laptop", "desktop", "watch"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];
/** Google's list has these; the others only change with a new version of the app. */
export const LIVE_KINDS: readonly DeviceKind[] = ["phone", "tablet", "watch"];
export const isDeviceKind = (k: string): k is DeviceKind => (DEVICE_KINDS as readonly string[]).includes(k);

export const seedPart = (v: string) => v.toLowerCase().replace(/[^a-z0-9+]/g, "");

export type PlayDevice = { brand: string; name: string; kind: DeviceKind };

/** Google's brand (lower case) → the brand as the lists spell it. */
const PLAY_BRANDS: Record<string, string> = {
  samsung: "Samsung", xiaomi: "Xiaomi", redmi: "Redmi", poco: "POCO", vivo: "vivo", iqoo: "iQOO", oppo: "OPPO", realme: "realme", oneplus: "OnePlus", google: "Google",
  motorola: "Motorola", nokia: "Nokia", hmd: "HMD", infinix: "Infinix", tecno: "Tecno", itel: "itel", honor: "Honor", huawei: "Huawei", nothing: "Nothing", sony: "Sony", asus: "ASUS",
  lava: "Lava", micromax: "Micromax", lenovo: "Lenovo", lge: "LG", tcl: "TCL", acer: "Acer", fossil: "Fossil", mobvoi: "Mobvoi",
};
const WATCH = /watch/i, TABLET = /\b(tab|tablet|slate|pad)\b|pad\b|tab\b|pad[ -]?[\dⅡ]|tab[a-z]?\d/i;
const NOT_A_DEVICE = /chromebook|chromebox|projector|\btv\b|\bbox\b|\bstick\b|\bhub\b|smart ?display|mediatek|development|\bkit\b|project tango|smartthings|gizmo|homeboy|chef collection|for business|amazon alexa|\bwear\b|smrat|gateway|dtab|lifetab|\bAI Yuanqi\b/i;

/** One line of Google's list as the shop would write it, or null when it is no phone, tablet or watch we know. */
export function playDevice(retail: string, marketing: string): PlayDevice | null {
  let brand = PLAY_BRANDS[retail.trim().toLowerCase()];
  if (!brand) return null;
  let name = marketing.replace(/\\'/g, "'").replace(/[™®]/g, "").replace(/Ⅱ/g, " II").replace(/Ⅲ/g, " III").replace(/”/g, "").split(/;| \/ |\/(?=[A-Z][a-z])/)[0]!.replace(/["']+/g, "").replace(/\s+/g, " ").trim();
  // "iQOO Pad2" is sold under vivo, "OnePlus Watch 3" under OPPO
  const own = Object.values(PLAY_BRANDS).find((b) => name.toLowerCase().startsWith(`${b.toLowerCase()} `));
  if (own) { brand = own; name = name.slice(own.length).replace(/^[\s-]+/, ""); }
  if (!name || name.length > 60 || !/^[\x20-\x7e]+$/.test(name) || /[_\\]/.test(name) || NOT_A_DEVICE.test(name)) return null;
  // model numbers: CPH2209, SM-A155F, 23021RAAEG
  if (/^[A-Z]{3,}-?\d{3,}[A-Z\d-]*$/.test(name) || /^[A-Z]{2}-[A-Z]\d{3}/.test(name) || /^\d{4,}/.test(name)) return null;
  const kind: DeviceKind = WATCH.test(name) ? "watch" : TABLET.test(name) ? "tablet" : "phone";
  if (kind === "tablet") name = name.replace(/^LenovoTAB/, "TAB").replace(/\bTAB/g, "Tab").replace(/\b(MI )?PAD\b/g, (m) => (m.startsWith("MI") ? "Mi Pad" : "Pad")).replace(/\bpad\b/g, "Pad").replace(/\btab\b/g, "Tab").replace(/\b(Tab|Pad)(?=\d)/g, "$1 ").replace(/\((\d(?:st|nd|rd|th)) gen\)/i, "($1 Gen)");
  return { brand, name, kind };
}

/** Google's file: UTF-16 text, columns Retail Branding, Marketing Name, Device, Model. */
export function readPlayList(csv: string) {
  const out = new Map<string, PlayDevice>();
  for (const line of csv.split(/\r?\n/).slice(1)) {
    const m = /^("(?:[^"]|"")*"|[^,]*),("(?:[^"]|"")*"|[^,]*),/.exec(line);
    if (!m) continue;
    const cell = (v: string) => (v.startsWith('"') ? v.slice(1, -1).replace(/""/g, '"') : v);
    const d = playDevice(cell(m[1]!), cell(m[2]!));
    if (d && !out.has(playMark(d))) out.set(playMark(d), d);
  }
  return out;
}
/** A short mark (FNV-1a) of a name in Google's list: the ones looked at when our list was made are kept as marks. */
export function playMark(d: { brand: string; name: string }) {
  let h = 0x811c9dc5;
  for (const c of `${d.brand}|${seedPart(d.name)}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}
