"use client";
import { BILL_MAX_BYTES, BILL_MAX_SIDE, BILL_QUALITY, billDisplayName, fitWithin, fmtBytes, isBillType, keepShrunk, photoNeedsShrink } from "@/lib/purchase-bills";

/**
 * Shrinks a supplier's bill in the browser before it is uploaded (docs/modules/purchases.md § Supplier's bill).
 * - Photos: long side fitted into 2000 px and saved as WebP at 0.8 (JPEG 0.85 where the browser can't write WebP,
 *   e.g. older Safari). A HEIC photo is converted when the browser can open it (Safari); otherwise sent as it is.
 * - PDFs: every large plain-JPEG image inside (a phone scan, a photographed page) is decoded, fitted into 2000 px and
 *   saved again as JPEG 0.8; the PDF is rewritten with compressed object streams. Text, vector pages and other kinds of
 *   image are left untouched, so a PDF straight from the supplier's billing software stays exactly as it was.
 * The original is kept whenever shrinking doesn't save at least 5 %.
 */
export type ShrunkBill = { file: File; before: number; after: number; error?: string };

export async function shrinkBill(file: File): Promise<ShrunkBill> {
  const before = file.size;
  if (!isBillType(file.type)) return { file, before, after: before, error: `${file.name}: only photos and PDF files` };
  let out = file;
  try {
    out = file.type === "application/pdf" ? await shrinkPdf(file) : await shrinkPhoto(file);
  } catch { out = file; } // never block an upload because shrinking failed
  const error = out.size > BILL_MAX_BYTES ? `${file.name} is still ${fmtBytes(out.size)} after shrinking (5 MB at most). Take photos of the pages instead, or split the PDF.` : undefined;
  return { file: out, before, after: out.size, error };
}

type Canvas = HTMLCanvasElement | OffscreenCanvas;
function canvasOf(w: number, h: number): Canvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas"); c.width = w; c.height = h; return c;
}
async function encode(c: Canvas, type: string, quality: number): Promise<Blob | null> {
  if ("convertToBlob" in c) return c.convertToBlob({ type, quality }).catch(() => null);
  return new Promise((r) => (c as HTMLCanvasElement).toBlob(r, type, quality));
}
/** Draws the bitmap fitted into BILL_MAX_SIDE on white (a transparent PNG would turn black as JPEG). */
function draw(bmp: ImageBitmap): Canvas {
  const { width, height } = fitWithin(bmp.width, bmp.height, BILL_MAX_SIDE);
  const c = canvasOf(width, height);
  const g = c.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  g.fillStyle = "#fff"; g.fillRect(0, 0, width, height);
  g.imageSmoothingQuality = "high";
  g.drawImage(bmp, 0, 0, width, height);
  return c;
}

async function shrinkPhoto(file: File): Promise<File> {
  const bmp = await createImageBitmap(file).catch(() => null); // HEIC outside Safari can't be opened: sent as it is
  if (!bmp) return file;
  try {
    const heic = /heic|heif/.test(file.type);
    if (!heic && !photoNeedsShrink({ size: file.size, width: bmp.width, height: bmp.height, type: file.type })) return file;
    const c = draw(bmp);
    let blob = await encode(c, "image/webp", BILL_QUALITY);
    if (!blob || blob.type !== "image/webp") blob = await encode(c, "image/jpeg", 0.85); // no WebP encoder: PNG would come back
    if (!blob) return file;
    if (!heic && !keepShrunk(file.size, blob.size)) return file;
    return new File([blob], billDisplayName(file.name, blob.type), { type: blob.type });
  } finally { bmp.close(); }
}

async function shrinkPdf(file: File): Promise<File> {
  const { shrinkPdfBytes } = await import("@/lib/pdf-shrink"); // pdf-lib loads only when a PDF is picked
  const r = await shrinkPdfBytes(new Uint8Array(await file.arrayBuffer()), async (jpeg) => {
    const bmp = await createImageBitmap(new Blob([jpeg as BlobPart], { type: "image/jpeg" })).catch(() => null);
    if (!bmp) return null;
    try {
      const c = draw(bmp);
      const blob = await encode(c, "image/jpeg", BILL_QUALITY);
      return blob ? { bytes: new Uint8Array(await blob.arrayBuffer()), width: c.width, height: c.height } : null;
    } finally { bmp.close(); }
  });
  // unreadable (encrypted) or nothing saved: the original goes up
  return r ? new File([r.bytes as BlobPart], billDisplayName(file.name, "application/pdf"), { type: "application/pdf" }) : file;
}
