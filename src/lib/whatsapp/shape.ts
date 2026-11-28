import type { WaMedia, WaOutgoing } from "./types";

/**
 * Meta's message object, shared by both drivers (Quikpair passes it through): what a message says in one line, the
 * file it carries, and the outgoing body for each kind.
 */
type Obj = Record<string, unknown>;
const o = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : typeof v === "number" ? String(v) : null);

export const MEDIA_TYPES = new Set(["image", "audio", "video", "document", "sticker"]);

/** The text a message shows in the chat list and thread (captions, button titles, a place's name…). */
export function bodyOf(msg: Obj): string | null {
  const type = str(msg.type) ?? "";
  const part = o(msg[type]);
  switch (type) {
    case "text": return str(part.body);
    case "image": case "video": case "document": return str(part.caption) ?? (type === "document" ? str(part.filename) : null);
    case "interactive": {
      const kind = str(part.type) ?? "";
      const r = o(part[kind]);
      return str(r.title) ?? str(r.body) ?? (kind === "nfm_reply" ? "Form answers" : null);
    }
    case "button": return str(part.text);
    case "location": return [str(part.name), str(part.address)].filter(Boolean).join(", ") || (part.latitude != null ? `${part.latitude}, ${part.longitude}` : null);
    case "reaction": return str(part.emoji);
    case "contacts": return (Array.isArray(msg.contacts) ? msg.contacts : []).map((c) => str(o(o(c).name).formatted_name)).filter(Boolean).join(", ") || null;
    case "template": return str(o(part).name);
    default: return null;
  }
}

/** The file a message carries, if any. */
export function mediaOf(msg: Obj): WaMedia | null {
  const type = str(msg.type) ?? "";
  if (!MEDIA_TYPES.has(type)) return null;
  const part = o(msg[type]);
  const ref = str(part.id);
  return ref ? { ref, mime: str(part.mime_type), filename: str(part.filename) } : null;
}

/** The message object Meta (and Quikpair) take for one outgoing message, without `to` / `messaging_product`. */
export function outgoingBody(m: WaOutgoing): Obj {
  const ctx = "replyTo" in m && m.replyTo ? { context: { message_id: m.replyTo } } : {};
  if (m.type === "text") return { type: "text", text: { body: m.text, preview_url: Boolean(m.previewUrl) }, ...ctx };
  if (m.type === "template") return { type: "template", template: { name: m.name, language: { code: m.language }, ...(m.components?.length ? { components: m.components } : {}) } };
  const media: Obj = { link: m.link };
  if (m.caption && m.type !== "audio") media.caption = m.caption;
  if (m.filename && m.type === "document") media.filename = m.filename;
  return { type: m.type, [m.type]: media, ...ctx };
}

/** One line for an outgoing message, kept on our copy. */
export function outgoingText(m: WaOutgoing): string | null {
  if (m.type === "text") return m.text;
  if (m.type === "template") return m.name;
  return m.caption ?? m.filename ?? null;
}

/** HMAC-SHA256 of `data` as lower-case hex (Workers: WebCrypto only). */
export async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
  return Array.from(mac, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Compare two strings in constant time. */
export function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export const asObj = o;
export const asStr = str;
/** A time given as unix seconds ("1759486811") or ISO text; now when missing. */
export function timeOf(v: unknown): Date {
  const s = str(v);
  if (!s) return new Date();
  const d = /^\d{9,11}$/.test(s) ? new Date(Number(s) * 1000) : new Date(s);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}
