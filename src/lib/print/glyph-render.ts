import type { LabelEl } from "@/lib/labels";
import { glyphKey, glyphToWire, packBits, type GlyphWire } from "./bitmap";

/**
 * BROWSER ONLY. Draws the label lines a printer's built-in font can't print (Malayalam, Hindi, Arabic, ₹…) on a canvas
 * at the printer's dpi and packs them to 1-bit pictures (lib/print/bitmap.ts). The pictures go with the print request;
 * the server embeds them as TSPL BITMAP / ZPL ^GFA. The text is drawn the way the preview draws it (lib/labels.ts
 * layout; components/products/LabelSheet.tsx): font size = the line's height, line box 1.15×, centred unless left.
 */
const FONT = `"Quikpair Currency", Arial, Helvetica, "Noto Sans", "Noto Sans Malayalam", "Noto Sans Devanagari", "Noto Sans Arabic", "Nirmala UI", sans-serif`;
/**
 * The new riyal / dirham signs come from our own font, which the browser fetches only once a page uses them
 * (unicode-range): load it before drawing, or the canvas draws an empty box. Call before renderGlyphs().
 */
export async function loadGlyphFonts(els: LabelEl[]) {
  if (typeof document === "undefined" || !document.fonts) return;
  if (!els.some((e) => e.kind === "text" && /[\u20c1\u20c3]/.test(e.text))) return;
  await document.fonts.load('16px "Quikpair Currency"', "\u20c1\u20c3").catch(() => undefined);
}
const plain = (s: string) => /^[\x20-\x7e]*$/.test(s);

export function renderGlyphs(els: LabelEl[], dpi: number): GlyphWire[] {
  if (typeof document === "undefined") return [];
  const d = (mm: number) => Math.round((mm * dpi) / 25.4);
  const out = new Map<string, GlyphWire>();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return [];
  for (const e of els) {
    if (e.kind !== "text" || plain(e.text)) continue;
    const key = glyphKey(e, dpi);
    if (out.has(key)) continue;
    const boxW = Math.max(1, d(e.wMm)), size = Math.max(6, d(e.hMm)), H = Math.max(1, Math.ceil(size * 1.15));
    const font = `${e.bold ? 700 : 400} ${size}px ${FONT}`;
    ctx.font = font;
    let text = e.text;
    if (ctx.measureText(text).width > boxW) {
      while (text.length > 1 && ctx.measureText(`${text}…`).width > boxW) text = text.slice(0, -1);
      text = `${text}…`;
    }
    const w = Math.max(1, Math.min(boxW, Math.ceil(ctx.measureText(text).width) + 1));
    canvas.width = w; canvas.height = H; // resizing clears the canvas and its settings
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, H);
    ctx.font = font; ctx.fillStyle = "#000"; ctx.textBaseline = "middle"; ctx.textAlign = "left";
    ctx.fillText(text, 0, H / 2);
    const px = ctx.getImageData(0, 0, w, H).data;
    const dots = new Uint8Array(w * H);
    // anti-aliased edges darker than half grey print
    for (let i = 0; i < w * H; i++) dots[i] = px[i * 4]! * 0.299 + px[i * 4 + 1]! * 0.587 + px[i * 4 + 2]! * 0.114 < 128 ? 1 : 0;
    const dx = e.align === "left" ? 0 : Math.max(0, e.align === "right" ? boxW - w : Math.round((boxW - w) / 2));
    out.set(key, glyphToWire(key, { ...packBits(dots, w, H), dx, dy: 0 }));
  }
  return [...out.values()];
}
