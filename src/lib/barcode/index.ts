import QRCode from "qrcode";
import { code128Modules } from "./code128";
import { code39Modules, code39Value } from "./code39";
import { completeGtin, gtinModules } from "./ean";

/**
 * Every barcode the labels can print (modules/products.md §Labels). Pure — the preview in the browser, the print page
 * and the label-printer encoders all ask this file what to draw, so they always agree.
 */
export const BARCODE_TYPES = ["C128", "EAN13", "EAN8", "UPCA", "C39", "QR"] as const;
export type BarcodeType = (typeof BARCODE_TYPES)[number];
export const BARCODE_TYPE_LABEL: Record<BarcodeType, string> = { C128: "Code 128", EAN13: "EAN-13", EAN8: "EAN-8", UPCA: "UPC-A", C39: "Code 39", QR: "QR code" };
export const isBarcodeType = (v: unknown): v is BarcodeType => (BARCODE_TYPES as readonly string[]).includes(v as string);

const ascii = (v: string) => [...v].filter((ch) => { const c = ch.charCodeAt(0); return c >= 32 && c <= 126; }).join("");

export type PickedBarcode = { type: BarcodeType; value: string; warning: string | null };

/**
 * What will really be printed for a wanted type and a value. A value the type can't carry (letters in an EAN, a wrong
 * check digit, small letters in Code 39…) falls back to Code 128, with a warning for the label screen. An EAN / UPC one
 * digit short gets its check digit.
 */
export function pickBarcode(want: BarcodeType, raw: string): PickedBarcode {
  const value = raw.trim();
  if (!value) return { type: want, value: "", warning: null };
  if (want === "QR") return { type: "QR", value, warning: null };
  const c128 = (warning: string | null): PickedBarcode => {
    const v = ascii(value);
    return { type: "C128", value: v, warning: v !== value ? "Letters outside English are left out of the barcode" : warning };
  };
  if (want === "EAN13" || want === "EAN8" || want === "UPCA") {
    const full = completeGtin(want, value);
    return full ? { type: want, value: full, warning: null } : c128(`Not a valid ${BARCODE_TYPE_LABEL[want]} — printed as Code 128`);
  }
  if (want === "C39") {
    const v = code39Value(value);
    return v ? { type: "C39", value: v, warning: null } : c128("Has characters Code 39 can't print — printed as Code 128");
  }
  return c128(null);
}

/** Quiet zone (modules) each side of a 1D barcode. */
export const QUIET = 10;

/** Module widths of a picked 1D barcode, bar first, alternating bar / space (no quiet zones). */
export function barcodeModules(b: { type: BarcodeType; value: string }): number[] {
  if (b.type === "EAN13" || b.type === "EAN8" || b.type === "UPCA") return gtinModules(b.type, b.value);
  if (b.type === "C39") return code39Modules(b.value);
  if (b.type === "QR") return [];
  return code128Modules(b.value);
}

/** Total width in modules, quiet zones included (QR: modules along one side, with a 2-module margin each side). */
export function barcodeWidth(b: { type: BarcodeType; value: string }): number {
  if (b.type === "QR") return qrMatrix(b.value).size + 4;
  return barcodeModules(b).reduce((a, m) => a + m, 0) + 2 * QUIET;
}

/** The QR matrix (error correction M): `size` modules a side, `dark(x, y)`. */
export function qrMatrix(value: string): { size: number; dark: (x: number, y: number) => boolean } {
  const m = QRCode.create(value || " ", { errorCorrectionLevel: "M" }).modules;
  return { size: m.size, dark: (x, y) => !!m.data[y * m.size + x] };
}

/**
 * An SVG of a picked barcode, `width` × `height` in the caller's units (mm on labels), quiet zones included. Bars are
 * rects, so it prints crisply at any size. Built from the code only (no user HTML).
 */
export function barcodeSvg(b: { type: BarcodeType; value: string }, opts: { width: number; height: number; unit?: string }): string {
  const u = opts.unit ?? "mm";
  const head = `<svg xmlns="http://www.w3.org/2000/svg" width="${opts.width}${u}" height="${opts.height}${u}"`;
  if (b.type === "QR") {
    const q = qrMatrix(b.value);
    const rects: string[] = [];
    for (let y = 0; y < q.size; y++) for (let x = 0; x < q.size; x++) if (q.dark(x, y)) rects.push(`<rect x="${x + 2}" y="${y + 2}" width="1" height="1"/>`);
    return `${head} viewBox="0 0 ${q.size + 4} ${q.size + 4}" shape-rendering="crispEdges" fill="#000">${rects.join("")}</svg>`;
  }
  const mods = barcodeModules(b);
  const total = mods.reduce((a, m) => a + m, 0) + 2 * QUIET;
  let x = QUIET; const rects: string[] = [];
  mods.forEach((w, i) => { if (i % 2 === 0) rects.push(`<rect x="${x}" y="0" width="${w}" height="1"/>`); x += w; });
  return `${head} viewBox="0 0 ${total} 1" preserveAspectRatio="none" shape-rendering="crispEdges" fill="#000">${rects.join("")}</svg>`;
}
