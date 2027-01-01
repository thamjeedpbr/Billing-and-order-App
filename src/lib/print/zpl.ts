import { QUIET } from "@/lib/barcode";
import { zplGraphic } from "./bitmap";
import { dots, type LabelPrinter, type ThermalEl, type ThermalJob } from "./label";

/**
 * ZPL II (Zebra). Pure. See lib/print/label.ts. One ^XA … ^XZ per row; identical rows are one format with ^PQn.
 * A line in another script comes with a picture the browser drew (`glyph`): it goes as ^GFA (ASCII hex).
 */
const NL = "\n";
/** field data with ^FH: the caret, tilde, underscore and backslash go as _hex */
const fd = (s: string) => [...s].map((c) => ("^~_\\".includes(c) ? `_${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}` : c)).join("");

function element(e: ThermalEl, x0: number, dpi: number): string[] {
  const x = x0 + dots(e.xMm, dpi), y = dots(e.yMm, dpi), w = dots(e.wMm, dpi), h = dots(e.hMm, dpi);
  if (e.kind === "text" && e.glyph) return [zplGraphic(x + e.glyph.dx, y + e.glyph.dy, e.glyph)];
  if (e.kind === "text") {
    // font 0 is scalable: about half as wide as it is tall
    const text = e.text.slice(0, Math.max(1, Math.floor(w / (h * 0.5))));
    const line = (dx: number) => `^FO${x + dx},${y}^A0N,${h},${h}^FB${w},1,0,${e.align === "left" ? "L" : e.align === "right" ? "R" : "C"}^FH^FD${fd(text)}\\&^FS`;
    return e.bold ? [line(0), line(1)] : [line(0)];
  }
  if (e.kind === "rule") return [`^FO${x},${y}^GB${Math.max(1, w)},${Math.max(1, h)},${Math.max(1, Math.min(w, h))}^FS`];
  if (e.type === "QR") {
    const cell = Math.max(1, Math.min(10, Math.floor(w / e.modules)));
    const side = cell * (e.modules - 4);
    return [`^FO${x + Math.round((w - side) / 2)},${y + Math.round((h - side) / 2)}^BQN,2,${cell}^FH^FDMA,${fd(e.value)}^FS`];
  }
  const narrow = Math.max(1, Math.min(10, Math.floor(w / e.modules)));
  const bx = x + Math.max(0, Math.round((w - (e.modules - 2 * QUIET) * narrow) / 2));
  const hh = Math.max(8, h);
  // the printer works out an EAN / UPC check digit itself: it is given the digits before it
  const cmd = e.type === "EAN13" ? `^BEN,${hh},N,N^FD${e.value.slice(0, 12)}` : e.type === "EAN8" ? `^B8N,${hh},N,N^FD${e.value.slice(0, 7)}` : e.type === "UPCA" ? `^BUN,${hh},N,N,N^FD${e.value.slice(0, 11)}`
    : e.type === "C39" ? `^B3N,N,${hh},N,N^FH^FD${fd(e.value)}` : `^BCN,${hh},N,N,N^FH^FD${fd(e.value)}`;
  return [`^FO${bx},${y}^BY${narrow},3^${cmd.slice(1)}^FS`];
}

export function encodeZpl(job: ThermalJob, p: LabelPrinter): string {
  const out: string[] = [];
  const sd = String(Math.max(0, Math.min(30, Math.round(p.darkness * 2)))).padStart(2, "0");
  for (const row of job.rows) {
    out.push("^XA", `^PW${dots(job.widthMm, p.dpi)}^LL${dots(job.heightMm, p.dpi)}`, `^MN${job.mark === "continuous" ? "N" : job.mark === "blackmark" ? "M" : "Y"}`,
      `~SD${sd}^PR${Math.max(1, Math.min(14, Math.round(p.speed)))}`, `^LH${Math.max(0, dots(p.offsetXMm, p.dpi))},${Math.max(0, dots(p.offsetYMm, p.dpi))}`);
    row.cells.forEach((cell, i) => { for (const e of cell ?? []) out.push(...element(e, dots(job.cellXMm[i] ?? 0, p.dpi), p.dpi)); });
    out.push(`^PQ${row.copies}`, "^XZ");
  }
  return out.join(NL) + NL;
}

/** Media calibration: the printer feeds and measures the label length. */
export const zplCalibrate = () => `~JC${NL}`;
