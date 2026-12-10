import { z } from "zod";
import { fromBase64, packBits, toBase64, widthBytes } from "./bitmap";

/**
 * A receipt as a picture for a network thermal printer (docs/33 P5 raster): the counter's browser draws the shop's own
 * receipt page (lib/print/receipt-picture.ts), so Arabic and the ZATCA QR print as they do on paper from the print
 * dialog. The picture travels as bands — many printers refuse one tall image — and is queued as `@@IMG:` lines, which
 * escpos.ts turns into GS v 0. Pure — no DOM, no I/O.
 */
export const BAND_ROWS = 512;
/** About 1.5 m of paper; a longer bill goes to the print dialog. */
export const MAX_ROWS = 12_000;

/** Dots across the printable width at 203 dpi: 72 mm on an 80 mm printer, 48 mm on a 58 mm one. */
export const pictureDots = (paperWidthMm: number) => (paperWidthMm >= 72 ? 576 : 384);

export const bandSchema = z.object({
  w: z.number().int().min(8).max(832),
  h: z.number().int().min(1).max(BAND_ROWS),
  /** base64 of the packed rows (bitmap.ts), 1 = black */
  data: z.string().min(4).max(80_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).refine((b) => { try { return fromBase64(b.data).length === widthBytes(b.w) * b.h; } catch { return false; } }, { message: "Bad picture size", path: ["data"] });
export const pictureSchema = z.array(bandSchema).min(1).max(Math.ceil(MAX_ROWS / BAND_ROWS));
export type Band = z.infer<typeof bandSchema>;

/** The print job's payload: one picture line a band. */
export const picturePayload = (bands: Band[]) => bands.map((b) => `@@IMG:${b.w}:${b.h}:${b.data}`).join("\n");

/** Cut a page of dots (truthy = black, row by row) into bands, top to bottom, with nothing lost between them. */
export function cutBands(dots: Uint8Array, w: number, h: number): Band[] {
  const out: Band[] = [];
  for (let y = 0; y < h; y += BAND_ROWS) {
    const rows = Math.min(BAND_ROWS, h - y);
    out.push({ w, h: rows, data: toBase64(packBits(dots.subarray(y * w, (y + rows) * w), w, rows).data) });
  }
  return out;
}

export type Rect = { x: number; y: number; w: number; h: number };
/**
 * Grey (0 black – 255 white) to black or white: text, lines and QR codes by a plain cut, so edges stay sharp; inside
 * `photos` (the shop's logo) the shades are spread over the dots (Floyd–Steinberg), or a pale logo would vanish.
 */
export function toDots(grey: Uint8Array, w: number, h: number, photos: Rect[] = []): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = grey[i]! < 140 ? 1 : 0;
  for (const r of photos) {
    const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y)), x1 = Math.min(w, Math.ceil(r.x + r.w)), y1 = Math.min(h, Math.ceil(r.y + r.h));
    const pw = x1 - x0;
    if (pw < 1 || y1 <= y0) continue;
    let row = new Float32Array(pw + 2), next = new Float32Array(pw + 2); // error carried right and down, one cell of margin
    for (let y = y0; y < y1; y++) {
      for (let x = 0; x < pw; x++) {
        const v = grey[y * w + x0 + x]! + row[x + 1]!;
        const black = v < 128;
        out[y * w + x0 + x] = black ? 1 : 0;
        const e = v - (black ? 0 : 255);
        row[x + 2]! += (e * 7) / 16; next[x]! += (e * 3) / 16; next[x + 1]! += (e * 5) / 16; next[x + 2]! += e / 16;
      }
      row = next; next = new Float32Array(pw + 2);
    }
  }
  return out;
}
