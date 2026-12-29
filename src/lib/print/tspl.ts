import { QUIET } from "@/lib/barcode";
import { tsplBitmap } from "./bitmap";
import { dots, type LabelPrinter, type ThermalEl, type ThermalJob } from "./label";

/**
 * TSPL / TSPL2 (TSC, Xprinter, Gprinter, most generic label printers). Pure. See lib/print/label.ts.
 * SIZE / GAP or BLINE / DENSITY / SPEED / DIRECTION / REFERENCE once, then per row CLS … PRINT 1,n.
 * A line in another script comes with a picture the browser drew (`glyph`): it goes as BITMAP (binary data).
 */
const NL = "\r\n";
/** built-in fonts at 203 dpi: name, character width, height (dots); on a 300 dpi head they are 1.5× */
const FONTS: Array<[string, number, number]> = [["1", 8, 12], ["2", 12, 20], ["3", 16, 24], ["4", 24, 32], ["5", 32, 48]];
const BARCODE: Record<string, string> = { C128: "128", EAN13: "EAN13", EAN8: "EAN8", UPCA: "UPCA", C39: "39" };
/** TSPL strings: a double quote is written \["]; nothing else is escaped */
const q = (s: string) => `"${s.replace(/"/g, '\\["]')}"`;
const mmText = (n: number) => String(Math.round(n * 100) / 100);

function pickFont(heightDots: number, widthDots: number, chars: number, dpi: number) {
  const k = dpi / 203;
  let pick = FONTS[0]!;
  // the tallest font that fits the line's height and, if one does, the whole text across
  for (const f of FONTS) if (f[2] * k <= heightDots && f[1] * k * chars <= widthDots) pick = f;
  return { name: pick[0], w: Math.round(pick[1] * k), h: Math.round(pick[2] * k) };
}

function element(e: ThermalEl, x0: number, dpi: number): string[] {
  const x = x0 + dots(e.xMm, dpi), y = dots(e.yMm, dpi), w = dots(e.wMm, dpi), h = dots(e.hMm, dpi);
  if (e.kind === "text" && e.glyph) return [tsplBitmap(x + e.glyph.dx, y + e.glyph.dy, e.glyph)];
  if (e.kind === "text") {
    const f = pickFont(Math.round(h * 1.2), w, e.text.length, dpi);
    const text = e.text.slice(0, Math.max(1, Math.floor(w / f.w)));
    const tx = x + (e.align === "left" ? 0 : Math.max(0, e.align === "right" ? w - text.length * f.w : Math.round((w - text.length * f.w) / 2))), ty = y + Math.max(0, Math.round((h - f.h) / 2));
    const line = (dx: number) => `TEXT ${tx + dx},${ty},"${f.name}",0,1,1,${q(text)}`;
    return e.bold ? [line(0), line(1)] : [line(0)]; // bold = struck twice, one dot apart
  }
  if (e.kind === "rule") return [`BAR ${x},${y},${Math.max(1, w)},${Math.max(1, h)}`];
  if (e.type === "QR") {
    const cell = Math.max(1, Math.min(10, Math.floor(w / e.modules)));
    const side = cell * (e.modules - 4);
    return [`QRCODE ${x + Math.round((w - side) / 2)},${y + Math.round((h - side) / 2)},M,${cell},A,0,${q(e.value)}`];
  }
  const bars = e.modules - 2 * QUIET;
  const narrow = Math.max(1, Math.floor(w / e.modules));
  const bx = x + Math.max(0, Math.round((w - bars * narrow) / 2));
  return [`BARCODE ${bx},${y},"${BARCODE[e.type] ?? "128"}",${Math.max(8, h)},0,0,${narrow},${e.type === "C39" ? narrow * 3 : narrow},${q(e.value)}`];
}

function setup(size: { widthMm: number; heightMm: number; gapMm: number; mark: ThermalJob["mark"] }, p: LabelPrinter): string[] {
  const gap = size.mark === "continuous" ? "GAP 0 mm,0 mm" : `${size.mark === "blackmark" ? "BLINE" : "GAP"} ${mmText(size.gapMm)} mm,0 mm`;
  return [`SIZE ${mmText(size.widthMm)} mm,${mmText(size.heightMm)} mm`, gap, `DENSITY ${Math.max(0, Math.min(15, Math.round(p.darkness)))}`, `SPEED ${Math.max(1, Math.min(14, Math.round(p.speed)))}`,
    "DIRECTION 1", `REFERENCE ${Math.max(0, dots(p.offsetXMm, p.dpi))},${Math.max(0, dots(p.offsetYMm, p.dpi))}`];
}

export function encodeTspl(job: ThermalJob, p: LabelPrinter): string {
  const out = setup(job, p);
  for (const row of job.rows) {
    out.push("CLS");
    row.cells.forEach((cell, i) => { for (const e of cell ?? []) out.push(...element(e, dots(job.cellXMm[i] ?? 0, p.dpi), p.dpi)); });
    out.push(`PRINT 1,${row.copies}`);
  }
  return out.join(NL) + NL;
}

export function tsplCalibrate(size: { widthMm: number; heightMm: number; gapMm: number; mark: ThermalJob["mark"] }, p: LabelPrinter): string {
  return [...setup(size, p), size.mark === "blackmark" ? "BLINEDETECT" : "GAPDETECT"].join(NL) + NL;
}
