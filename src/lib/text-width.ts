// ---------- measuring words (Arial / Helvetica widths, 1/1000 of the letter size) ----------
const WIDTHS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015,
  667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333,
  556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
/** Width of a line in units of its letter size. Other scripts are taken as fairly wide, so they shrink sooner, not later. */
export function textWidth(s: string, bold: boolean): number {
  let n = 0;
  for (const c of s) { const i = c.codePointAt(0)! - 32; n += i >= 0 && i < WIDTHS.length ? WIDTHS[i]! : /\p{M}/u.test(c) ? 200 : 700; }
  return (n / 1000) * (bold ? 1.08 : 1);
}
/** How much of its letter size a line keeps to fit `max` (same unit as `size`), never less than `min`. */
export const fitScale = (s: string, bold: boolean, size: number, max: number, min: number) => Math.max(min, Math.min(1, (max * 0.97) / (textWidth(s, bold) * size || 1)));
