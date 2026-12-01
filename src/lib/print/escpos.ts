/**
 * Plain-text ticket (renderKot / test page) → the bytes a thermal printer understands (kitchen-orders.md §3).
 * ESC/POS for almost every 58/80 mm printer (Epson, TVS-E, Xprinter, Retsol…); Star line mode for Star printers;
 * "text" sends the words only. Lines starting with "***" (NEW / ADDED / CANCEL header) and "Token:" print bold and
 * double height so they are seen across a kitchen. Characters outside plain ASCII print as "?" (the printer's code page
 * can't show them). A line made by `qrLine(data)` prints as a QR code on ESC/POS printers (GS ( k, model 2, centred) —
 * the ZATCA QR on Saudi receipts (sale-receipt.ts); Star and "text" printers leave it out.
 */
export type PrinterProfile = { profile?: string | null; cut?: boolean | null; buzzer?: boolean | null };

const ESC = 0x1b, GS = 0x1d;
const ascii = (s: string) => Array.from(s, (c) => { const n = c.charCodeAt(0); return n >= 0x20 && n <= 0x7e ? n : 0x3f; });
const QR_PREFIX = "@@QR:";
/** A ticket line that prints as a QR code (ASCII data, up to 700 bytes). */
export const qrLine = (data: string) => QR_PREFIX + data;

const IMG_PREFIX = "@@IMG:";
/**
 * A ticket line that prints as a picture (docs/33 P5 raster): a 1-bit bitmap (lib/print/bitmap.ts packBits — rows of
 * `widthBytes(w)` bytes, 1 = black) as `@@IMG:<w>:<h>:<base64>`. For the words the printer's font can't print (Arabic
 * headings and names); ESC/POS prints it centred with GS v 0, Star and "text" leave it out.
 */
export const imageLine = (b: { w: number; h: number; data: Uint8Array }) => `${IMG_PREFIX}${b.w}:${b.h}:${btoa(String.fromCharCode(...b.data))}`;

/** GS v 0 m xL xH yL yH d…: the raster bit image, centred. Bad or oversized data prints nothing. */
function imageBytes(spec: string): number[] {
  const m = /^(\d+):(\d+):([A-Za-z0-9+/=]+)$/.exec(spec);
  if (!m) return [];
  const w = Number(m[1]), h = Number(m[2]), xb = Math.ceil(w / 8);
  if (!w || !h || w > 832 || h > 2400) return [];
  let bin: string;
  try { bin = atob(m[3]!); } catch { return []; }
  if (bin.length !== xb * h) return [];
  const data = Array.from(bin, (c) => c.charCodeAt(0));
  return [ESC, 0x61, 0x01, GS, 0x76, 0x30, 0x00, xb & 0xff, xb >> 8, h & 0xff, h >> 8, ...data, ESC, 0x61, 0x00];
}

/** GS ( k: select model 2, module size 6, error correction M, store the data, print it — centred. */
function qrBytes(data: string): number[] {
  const d = ascii(data).slice(0, 700), n = d.length + 3;
  return [ESC, 0x61, 0x01,
    GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00,
    GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 0x06,
    GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31,
    GS, 0x28, 0x6b, n & 0xff, n >> 8, 0x31, 0x50, 0x30, ...d,
    GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30,
    0x0a, ESC, 0x61, 0x00];
}
const loud = (line: string) => line.startsWith("***") || line.startsWith("Token:");

export function toPrinterBytes(text: string, p: PrinterProfile): Uint8Array {
  const out: number[] = [];
  const profile = p.profile === "star" || p.profile === "text" ? p.profile : "escpos";
  if (profile !== "text") out.push(ESC, 0x40); // initialise
  for (const line of text.split("\n")) {
    if (line.startsWith(QR_PREFIX)) { if (profile === "escpos") out.push(...qrBytes(line.slice(QR_PREFIX.length))); continue; }
    if (line.startsWith(IMG_PREFIX)) { if (profile === "escpos") out.push(...imageBytes(line.slice(IMG_PREFIX.length))); continue; }
    const big = profile !== "text" && loud(line);
    if (big) out.push(...(profile === "star" ? [ESC, 0x45, ESC, 0x68, 0x01] : [ESC, 0x45, 0x01, GS, 0x21, 0x01]));
    out.push(...ascii(line), 0x0a);
    if (big) out.push(...(profile === "star" ? [ESC, 0x46, ESC, 0x68, 0x00] : [ESC, 0x45, 0x00, GS, 0x21, 0x00]));
  }
  out.push(0x0a, 0x0a, 0x0a, 0x0a); // feed past the cutter
  if (profile === "escpos") {
    if (p.cut ?? true) out.push(GS, 0x56, 0x42, 0x00); // feed + partial cut
    if (p.buzzer) out.push(ESC, 0x42, 0x03, 0x02); // kitchen buzzer: 3 beeps (ESC B n t)
  } else if (profile === "star") {
    if (p.cut ?? true) out.push(ESC, 0x64, 0x03);
    if (p.buzzer) out.push(0x07);
  }
  return Uint8Array.from(out);
}
