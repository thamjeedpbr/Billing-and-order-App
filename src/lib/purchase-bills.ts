/**
 * The supplier's bill on a purchase (docs/modules/purchases.md § Supplier's bill): where its files go and how big they
 * may be. Pure functions, shared by the browser (shrinking before upload) and the server (the storage key), so both are
 * tested without a browser or a store.
 *
 * Files sit in the business's own store (lib/files/storage.ts, `attachments` bucket) under
 *   `<business_id>/purchases/<supplier>/<purchase date>/<purchase no>-<random>.<ext>`
 * The leading business id is what picks the business's store (files/config.ts ownerOfKey); the random part keeps two
 * files of the same purchase (or two purchases with the same number on one day) from ever overwriting each other.
 */

/** One upload at most this big after shrinking (the server action body limit is 6 MB, next.config.ts). */
export const BILL_MAX_BYTES = 5 * 1024 * 1024;
/** Files on one purchase. */
export const BILL_MAX_FILES = 12;
/** Long side of a bill photo after shrinking: small print on an A4 bill stays readable at 2000 px (~170 dpi). */
export const BILL_MAX_SIDE = 2000;
/** WebP / JPEG quality: no visible loss on printed text, a 4 MB phone photo comes down to ~300–600 KB. */
export const BILL_QUALITY = 0.8;
/** A photo smaller than this and already within BILL_MAX_SIDE is sent as it is (re-encoding would gain little). */
export const BILL_SMALL_PHOTO = 300 * 1024;
/** An image inside a PDF smaller than this is left alone (logos, stamps). */
export const PDF_IMAGE_MIN_BYTES = 120 * 1024;

export const BILL_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "application/pdf"] as const;
export const BILL_ACCEPT = "image/*,application/pdf";
export const isBillType = (t: string) => (BILL_TYPES as readonly string[]).includes(t);

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif", "application/pdf": "pdf" };
export const extOf = (contentType: string) => EXT[contentType] ?? "bin";

/**
 * A name made safe for a storage folder: accents dropped, anything but letters, digits, `.`, `_` and `-` becomes `-`,
 * no leading dots (no `..`), at most `max` characters. Never empty.
 */
export function safeSegment(raw: string | null | undefined, fallback = "unknown", max = 40): string {
  const s = String(raw ?? "")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, max)
    .replace(/[-.]+$/g, "");
  return s || fallback;
}

/** `YYYY-MM-DD`, or `undated` for anything that isn't one. */
export function safeDay(day: string | null | undefined): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(day ?? "") ? day! : "undated";
}

/** The storage key of one bill file. `unique` = a random id from the caller (crypto.randomUUID on the server). */
export function purchaseBillKey(o: { businessId: number; supplier: string | null | undefined; day: string | null | undefined; docNo: string | null | undefined; purchaseId: number; contentType: string; unique: string }): string {
  if (!Number.isInteger(o.businessId) || o.businessId <= 0) throw new Error("purchaseBillKey: business id");
  const doc = safeSegment(o.docNo, `purchase-${o.purchaseId}`, 30);
  const rand = o.unique.replace(/[^A-Za-z0-9]/g, "").slice(0, 12) || "x";
  return `${o.businessId}/purchases/${safeSegment(o.supplier, "no-supplier")}/${safeDay(o.day)}/${doc}-${rand}.${extOf(o.contentType)}`;
}

/** The name shown in the list: what the user picked, with the extension of what was stored (a .jpg sent as .webp). */
export function billDisplayName(original: string, contentType: string): string {
  const base = (original || "bill").replace(/\.[A-Za-z0-9]{1,5}$/, "").slice(0, 80) || "bill";
  return `${base}.${extOf(contentType)}`;
}

/** Width and height after fitting the long side into `maxSide` (never enlarged; at least 1 px). */
export function fitWithin(width: number, height: number, maxSide = BILL_MAX_SIDE): { width: number; height: number; scaled: boolean } {
  const long = Math.max(width, height);
  if (!(long > maxSide)) return { width, height, scaled: false };
  const k = maxSide / long;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), scaled: true };
}

/** Is a photo worth re-encoding? Big files and big pictures are; a small screenshot already in WebP isn't. */
export function photoNeedsShrink(o: { size: number; width: number; height: number; type: string }): boolean {
  if (o.size > BILL_SMALL_PHOTO) return true;
  if (Math.max(o.width, o.height) > BILL_MAX_SIDE) return true;
  return o.type === "image/png" && o.size > 150 * 1024; // PNG photos are huge for what they hold
}

/** Keep the shrunk copy only when it really is smaller (≥ 5 %); otherwise the original goes up unchanged. */
export function keepShrunk(originalBytes: number, shrunkBytes: number | null | undefined): boolean {
  return !!shrunkBytes && shrunkBytes > 0 && shrunkBytes < originalBytes * 0.95;
}

/**
 * An image inside a PDF that can be re-encoded in the browser: a plain JPEG (DCTDecode, 8 bits, RGB or grey — an
 * ICC-based colour space counts by its number of components) that is big enough to matter. Everything else — masks,
 * CMYK (browsers decode Adobe CMYK JPEGs inconsistently), Flate / JBIG2 / CCITT scans, indexed colours, images with a
 * Decode array — is left byte-for-byte as it was.
 */
export function pdfImageReencodable(o: { filter: string | string[] | null; bitsPerComponent: number | null; colorSpace: string | null; components?: number | null; isMask: boolean; hasDecode: boolean; bytes: number }): boolean {
  const filters = Array.isArray(o.filter) ? o.filter : o.filter ? [o.filter] : [];
  if (filters.length !== 1 || filters[0] !== "DCTDecode") return false;
  if (o.isMask || o.hasDecode) return false;
  if (o.bitsPerComponent !== null && o.bitsPerComponent !== 8) return false;
  if (o.colorSpace === "ICCBased") { if (o.components !== 1 && o.components !== 3) return false; }
  else if (o.colorSpace !== "DeviceRGB" && o.colorSpace !== "DeviceGray") return false;
  return o.bytes >= PDF_IMAGE_MIN_BYTES;
}

/** "3.4 MB", "820 KB" */
export function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}
