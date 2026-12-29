import { z } from "zod";

/**
 * 1-bit pictures for thermal label printers (modules/products.md §Labels › Other scripts). A printer's built-in fonts
 * know only plain English letters, so a line in Malayalam, Hindi, Arabic (or with ₹) is drawn by the BROWSER on a
 * canvas at the printer's dpi (lib/print/glyph-render.ts), packed here, sent with the job, and embedded as TSPL
 * `BITMAP` / ZPL `^GFA`. Pure — no I/O, no DOM.
 *
 * A bitmap is rows of `widthBytes = ceil(w / 8)` bytes, most significant bit = leftmost dot, bit 1 = black.
 */
export type Bitmap = { w: number; h: number; data: Uint8Array };
/** A drawn line of text: the picture plus where it sits inside the text's box (dots from the box's top-left). */
export type Glyph = Bitmap & { dx: number; dy: number };

export const widthBytes = (w: number) => Math.ceil(w / 8);

/** Pack one value per dot (truthy = black), row by row, into a bitmap. */
export function packBits(dots: ArrayLike<number | boolean>, w: number, h: number): Bitmap {
  const wb = widthBytes(w);
  const data = new Uint8Array(wb * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (dots[y * w + x]) data[y * wb + (x >> 3)]! |= 0x80 >> (x & 7);
  return { w, h, data };
}

/** Bytes as a "byte string" — one char (0–255) a byte — the form label commands are built in (lib/print/label.ts). */
export const byteString = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x2000) s += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  return s;
};

/**
 * TSPL `BITMAP x,y,widthBytes,height,0,<raw bytes>`. Mode 0 = overwrite. TSPL prints the 0 bits, so the bytes go
 * inverted. The data is binary (any byte, NUL included): the command string is a byte string.
 */
export function tsplBitmap(x: number, y: number, b: Bitmap): string {
  const inv = new Uint8Array(b.data.length);
  for (let i = 0; i < b.data.length; i++) inv[i] = ~b.data[i]! & 0xff;
  return `BITMAP ${Math.max(0, Math.round(x))},${Math.max(0, Math.round(y))},${widthBytes(b.w)},${b.h},0,${byteString(inv)}`;
}

/** ZPL `^FOx,y^GFA,total,total,widthBytes,<hex>^FS` — ASCII hex, 1 bits print. */
export function zplGraphic(x: number, y: number, b: Bitmap): string {
  let hex = "";
  for (const v of b.data) hex += v.toString(16).toUpperCase().padStart(2, "0");
  return `^FO${Math.max(0, Math.round(x))},${Math.max(0, Math.round(y))}^GFA,${b.data.length},${b.data.length},${widthBytes(b.w)},${hex}^FS`;
}

// ---------- base64 (browser, Workers and Node all have btoa / atob) ----------
export const toBase64 = (bytes: Uint8Array) => btoa(byteString(bytes));
export const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// ---------- glyphs on the wire: the browser draws them, the job carries them ----------
/**
 * Which text a glyph is for: the dpi, the text box in dots, bold, alignment and the words. The browser and the server
 * work it out from the same layout (lib/labels.ts), so a glyph lands on exactly the line it was drawn for.
 */
export function glyphKey(e: { wMm: number; hMm: number; bold: boolean; align?: "left" | "right"; text: string }, dpi: number): string {
  const d = (mm: number) => Math.round((mm * dpi) / 25.4);
  return `${dpi}|${d(e.wMm)}|${d(e.hMm)}|${e.bold ? 1 : 0}|${e.align ?? "c"}|${e.text}`;
}

export const MAX_GLYPHS = 1500;
export const glyphWireSchema = z.object({
  key: z.string().min(1).max(600),
  w: z.number().int().min(1).max(3000),
  h: z.number().int().min(1).max(800),
  dx: z.number().int().min(-50).max(3000),
  dy: z.number().int().min(-50).max(800),
  /** base64 of the packed rows */
  data: z.string().max(400_000).regex(/^[A-Za-z0-9+/]*={0,2}$/),
}).refine((g) => Math.floor((g.data.length * 3) / 4) - (g.data.endsWith("==") ? 2 : g.data.endsWith("=") ? 1 : 0) === widthBytes(g.w) * g.h, { message: "Bad picture size", path: ["data"] });
export type GlyphWire = z.infer<typeof glyphWireSchema>;
export type GlyphMap = Map<string, Glyph>;

export function glyphMap(list: GlyphWire[] | null | undefined): GlyphMap {
  const m: GlyphMap = new Map();
  for (const g of (list ?? []).slice(0, MAX_GLYPHS)) m.set(g.key, { w: g.w, h: g.h, dx: g.dx, dy: g.dy, data: fromBase64(g.data) });
  return m;
}
export const glyphToWire = (key: string, g: Glyph): GlyphWire => ({ key, w: g.w, h: g.h, dx: g.dx, dy: g.dy, data: toBase64(g.data) });
