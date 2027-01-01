import "server-only";
import { AppError } from "@/lib/errors";
import { deleteFile, readFile, uploadFile } from "@/lib/files/storage";

/**
 * docs/27 — the online store's pictures: categories, products, banners and the store's logo / app icon (brand). Stored in the private `products` bucket
 * under `<business_id>/store/<kind>/<uuid>.<ext>` and served by the public `/api/store/v1/images/<key>` route — they are
 * meant to be seen by anyone who opens the shop. Nothing outside `…/store/` can ever be served by that route.
 */
export const STORE_IMAGE_KINDS = ["category", "product", "banner", "brand", "qrmenu"] as const;
export type StoreImageKind = (typeof STORE_IMAGE_KINDS)[number];
export const MAX_STORE_IMAGE_BYTES = 3 * 1024 * 1024;
const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
export const STORE_IMAGE_KEY_RE = /^(\d+)\/store\/(category|product|banner|brand|qrmenu)\/[0-9a-f-]{36}\.(jpg|png|webp)$/;

/** Upload one picture for business `bid`; returns its storage key. */
export async function uploadStoreImage(bid: number, kind: StoreImageKind, file: File): Promise<string> {
  if (!file || !file.size) throw new AppError("Pick a picture", "file");
  if (file.size > MAX_STORE_IMAGE_BYTES) throw new AppError("The picture is larger than 3 MB", "file");
  const ext = TYPES[file.type];
  if (!ext) throw new AppError("Only JPG, PNG or WebP pictures", "file");
  const key = `${bid}/store/${kind}/${crypto.randomUUID()}.${ext}`;
  await uploadFile("products", key, new Uint8Array(await file.arrayBuffer()), file.type);
  return key;
}

/** Remove pictures no longer used (best effort: a row already points elsewhere, an orphan file harms nobody). */
export async function dropStoreImages(bid: number, keys: Array<string | null | undefined>) {
  for (const k of keys) if (k && isStoreImageOf(bid, k)) await deleteFile("products", k).catch(() => undefined);
}

export const isStoreImageOf = (bid: number, key: string) => { const m = STORE_IMAGE_KEY_RE.exec(key); return !!m && Number(m[1]) === bid; };

/** The picture's address: relative for the app's own screens, absolute (with the API's base) for the Store API. */
export const storeImageUrl = (key: string | null | undefined, base = "") => (key ? `${base}/api/store/v1/images/${key}` : null);

/** For the image route: the bytes of a store picture, or null (wrong shape, or not there). */
export async function readStoreImage(key: string) {
  if (!STORE_IMAGE_KEY_RE.test(key)) return null;
  return readFile("products", key);
}
