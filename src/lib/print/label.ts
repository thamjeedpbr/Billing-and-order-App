import { layoutLabel, pageOf, type LabelContext, type LabelEl, type LabelRunItem, type LabelTemplate } from "@/lib/labels";
import { encodeTspl, tsplCalibrate } from "./tspl";
import { encodeZpl, zplCalibrate } from "./zpl";

/**
 * Labels for a thermal label printer (TSPL: TSC / Xprinter / Gprinter and most generic ones; ZPL: Zebra). The layout is
 * the same one the preview and the browser print use (lib/labels.ts `layoutLabel`), turned into the printer's own
 * commands: its barcodes, its QR code, its built-in fonts. Pure — no I/O.
 *
 * Built-in fonts only know plain English letters, digits and signs. A line with any other script (Malayalam, Hindi,
 * Arabic, ₹…) is LEFT OUT here — it is never printed as "?" — and counted in `skippedLines` so the screen can say so.
 * (Drawing those lines as a picture needs a font renderer the Workers runtime doesn't have.) Print such labels from
 * the browser instead.
 */
export type LabelPrinter = { profile: "tspl" | "zpl"; dpi: number; darkness: number; speed: number; offsetXMm: number; offsetYMm: number; gapMm: number | null };
export const LABEL_PROFILES = ["tspl", "zpl"] as const;
export const isLabelProfile = (p: string | null | undefined): p is "tspl" | "zpl" => p === "tspl" || p === "zpl";

/** One printed row of the roll: a label per position across (null = left empty), printed `copies` times. */
export type ThermalRow = { cells: Array<LabelEl[] | null>; copies: number };
export type ThermalJob = { widthMm: number; heightMm: number; gapMm: number; mark: "gap" | "blackmark" | "continuous"; cellXMm: number[]; rows: ThermalRow[] };

export const isAscii = (s: string) => /^[\x20-\x7e]*$/.test(s);
export const dots = (mm: number, dpi: number) => Math.round((mm * dpi) / 25.4);

/** The currency sign a built-in font can print: the sign itself when it is plain (like $), else the code ("INR "). */
export const thermalSym = (sym: string, currencyCode: string | null | undefined) => (isAscii(sym) ? sym : currencyCode ? `${currencyCode} ` : "");

/**
 * The run as rows for the printer. Labels fill the roll left to right; rows that come out identical are one row with
 * `copies` (so 100 of one item is sent once and printed 100 times by the printer itself).
 */
export function buildThermalJob(t: LabelTemplate, items: LabelRunItem[], ctx: LabelContext, gapMm?: number | null): { job: ThermalJob; labels: number; skippedLines: number } {
  const page = pageOf({ ...t, media: "roll" });
  const cellXMm = Array.from({ length: t.across }, (_, i) => t.leftMm + i * (t.labelWMm + t.colGapMm));
  const rows: ThermalRow[] = [];
  let skippedLines = 0, labels = 0;
  let open: { cells: Array<LabelEl[] | null>; keys: string[] } | null = null;
  const sig = (keys: string[]) => keys.join("\u0001");
  let lastSig = "";
  const push = (cells: Array<LabelEl[] | null>, keys: string[], copies: number) => {
    const s = sig(keys);
    const prev = rows[rows.length - 1];
    if (prev && s === lastSig && keys.length === t.across) prev.copies += copies;
    else rows.push({ cells, copies });
    lastSig = s;
  };
  for (const item of items) {
    let left = Math.floor(item.qty);
    if (left <= 0) continue;
    labels += left;
    const all = layoutLabel(item, t, ctx).els;
    const els = all.filter((e) => e.kind !== "text" || isAscii(e.text));
    skippedLines += all.length - els.length;
    while (left > 0) {
      if (!open) {
        const full = Math.floor(left / t.across);
        if (full > 0) { push(Array.from({ length: t.across }, () => els), Array.from({ length: t.across }, () => item.key), full); left -= full * t.across; continue; }
        open = { cells: [], keys: [] };
      }
      open.cells.push(els); open.keys.push(item.key); left--;
      if (open.cells.length === t.across) { push(open.cells, open.keys, 1); open = null; }
    }
  }
  if (open) { while (open.cells.length < t.across) open.cells.push(null); push(open.cells, [...open.keys, "-"], 1); }
  return { job: { widthMm: page.wMm, heightMm: t.labelHMm, gapMm: gapMm ?? t.rollGapMm, mark: t.rollMark, cellXMm, rows }, labels, skippedLines };
}

/** The printer's own commands for a job — plain text, sent to the printer byte for byte. */
export function encodeLabels(job: ThermalJob, p: LabelPrinter): string {
  return p.profile === "zpl" ? encodeZpl(job, p) : encodeTspl(job, p);
}

/** "Find the gap": the printer feeds a few labels and learns where each one starts. */
export function calibrateLabels(size: { widthMm: number; heightMm: number; gapMm: number; mark: ThermalJob["mark"] }, p: LabelPrinter): string {
  return p.profile === "zpl" ? zplCalibrate() : tsplCalibrate(size, p);
}

/** A label job's payload as the bytes to send (the commands are plain ASCII; nothing is converted). */
export function labelPayloadBytes(payload: string): Uint8Array {
  return Uint8Array.from(payload, (c) => { const n = c.charCodeAt(0); return n <= 0xff ? n : 0x3f; });
}
