import { isPlacedLabel, layoutLabel, pageOf, type LabelContext, type LabelEl, type LabelRunItem, type LabelTemplate, type PlacedLabel } from "@/lib/labels";
import { fromBase64, glyphKey, toBase64, type Glyph, type GlyphMap } from "./bitmap";
import { encodeTspl, tsplCalibrate } from "./tspl";
import { encodeZpl, zplCalibrate } from "./zpl";

/**
 * Labels for a thermal label printer (TSPL: TSC / Xprinter / Gprinter and most generic ones; ZPL: Zebra). The layout is
 * the same one the preview and the browser print use (lib/labels.ts `layoutLabel` / `layoutContent`), turned into the
 * printer's own commands: its barcodes, its QR code, its built-in fonts. Pure — no I/O.
 *
 * Built-in fonts only know plain English letters, digits and signs. A line in any other script (Malayalam, Hindi,
 * Arabic, ₹…) is printed as a PICTURE the browser drew at the printer's dpi (`opts.glyphs`, lib/print/bitmap.ts) —
 * TSPL `BITMAP`, ZPL `^GFA`. Without a picture for it, the currency sign is swapped for its code ("INR 120.00") when
 * that leaves plain letters; otherwise the line is LEFT OUT (never printed as "?") and counted in `skippedLines`.
 *
 * Commands are a "byte string" (one char = one byte): TSPL bitmaps are binary. `labelPayloadBytes` turns it into
 * bytes; `labelPayloadForQueue` makes it safe for the `print_jobs.payload` text column (no NUL there).
 */
export type LabelPrinter = { profile: "tspl" | "zpl"; dpi: number; darkness: number; speed: number; offsetXMm: number; offsetYMm: number; gapMm: number | null };
export const LABEL_PROFILES = ["tspl", "zpl"] as const;
export const isLabelProfile = (p: string | null | undefined): p is "tspl" | "zpl" => p === "tspl" || p === "zpl";

/** One printed row of the roll: a label per position across (null = left empty), printed `copies` times. */
export type ThermalEl = LabelEl & { glyph?: Glyph };
export type ThermalRow = { cells: Array<ThermalEl[] | null>; copies: number };
export type ThermalJob = { widthMm: number; heightMm: number; gapMm: number; mark: "gap" | "blackmark" | "continuous"; cellXMm: number[]; rows: ThermalRow[] };

export const isAscii = (s: string) => /^[\x20-\x7e]*$/.test(s);
export const dots = (mm: number, dpi: number) => Math.round((mm * dpi) / 25.4);

/** The currency sign a built-in font can print: the sign itself when it is plain (like $), else the code ("INR "). */
export const thermalSym = (sym: string, currencyCode: string | null | undefined) => (isAscii(sym) ? sym : currencyCode ? `${currencyCode} ` : "");

/** How lines in other scripts are printed: pictures drawn by the browser, else the currency code in place of its sign. */
export type ThermalOpts = { dpi?: number; glyphs?: GlyphMap | null; asciiSym?: string | null };
/** A label of a run: a product label (laid out here) or one already placed (a used-phone tag, a repair sticker). */
export type ThermalItem = LabelRunItem | (PlacedLabel & { qty: number });

/** A label's elements as the printer gets them: plain lines as they are, other scripts as a picture (or left out). */
export function thermalEls(all: LabelEl[], ctx: LabelContext, opts: ThermalOpts = {}): { els: ThermalEl[]; skipped: number } {
  const els: ThermalEl[] = [];
  let skipped = 0;
  for (const e of all) {
    if (e.kind !== "text" || isAscii(e.text)) { els.push(e); continue; }
    const g = opts.dpi && opts.glyphs ? opts.glyphs.get(glyphKey(e, opts.dpi)) : undefined;
    if (g) { els.push({ ...e, glyph: g }); continue; }
    const swapped = ctx.sym && opts.asciiSym != null ? e.text.split(ctx.sym).join(opts.asciiSym).trim() : null;
    if (swapped && isAscii(swapped)) { els.push({ ...e, text: swapped }); continue; }
    skipped++;
  }
  return { els, skipped };
}

/**
 * The run as rows for the printer. Labels fill the roll left to right; rows that come out identical are one row with
 * `copies` (so 100 of one item is sent once and printed 100 times by the printer itself).
 */
export function buildThermalJob(t: LabelTemplate, items: ThermalItem[], ctx: LabelContext, gapMm?: number | null, opts: ThermalOpts = {}): { job: ThermalJob; labels: number; skippedLines: number } {
  const page = pageOf({ ...t, media: "roll" });
  const cellXMm = Array.from({ length: t.across }, (_, i) => t.leftMm + i * (t.labelWMm + t.colGapMm));
  const rows: ThermalRow[] = [];
  let skippedLines = 0, labels = 0;
  let open: { cells: Array<ThermalEl[] | null>; keys: string[] } | null = null;
  const sig = (keys: string[]) => keys.join("\u0001");
  let lastSig = "";
  const push = (cells: Array<ThermalEl[] | null>, keys: string[], copies: number) => {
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
    const { els, skipped } = thermalEls(isPlacedLabel(item) ? item.els : layoutLabel(item, t, ctx).els, ctx, opts);
    skippedLines += skipped;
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

/** Marks a queued label payload stored as base64 (it holds binary picture data). */
const B64 = "\u0001b64,";

/** A label job's payload as the bytes to send: a byte string as it is, or one stored as base64 by `labelPayloadForQueue`. */
export function labelPayloadBytes(payload: string): Uint8Array {
  if (payload.startsWith(B64)) return fromBase64(payload.slice(B64.length));
  return Uint8Array.from(payload, (c) => { const n = c.charCodeAt(0); return n <= 0xff ? n : 0x3f; });
}

/** Commands for the `print_jobs.payload` text column: plain ones as they are; with binary (TSPL pictures) as base64. */
export function labelPayloadForQueue(commands: string): string {
  return /[^\t\n\r\x20-\x7e]/.test(commands) ? B64 + toBase64(labelPayloadBytes(commands)) : commands;
}
