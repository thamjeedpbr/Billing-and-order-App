import "server-only";
import { and, eq, isNull, ne } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { logEvent } from "@/lib/db/log";
import type { Session } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { dropStoreImages, storeImageUrl, uploadStoreImage } from "@/lib/store/images";

const IMAGE_PATH = "/api/store/v1/images/";
const keyOf = (url: string | null) => (url?.includes(IMAGE_PATH) ? url.slice(url.indexOf(IMAGE_PATH) + IMAGE_PATH.length) : null);

/**
 * modules/products.md — a product's own picture (`products.image_url`): uploaded or removed on its own, so nothing else
 * on the product (prices, stock settings) is saved with it. The link is absolute: the QR menu and the online store only
 * use https links.
 */
export async function setProductPicture(session: Session, productId: number, file: File | null): Promise<{ url: string | null }> {
  const db = await getDb(), bid = session.business!.id;
  const own = and(eq(s.products.id, productId), eq(s.products.businessId, bid), isNull(s.products.deletedAt));
  const [found] = await db.select({ id: s.products.id }).from(s.products).where(own);
  if (!found) throw new AppError("Product not found");
  const key = file ? await uploadStoreImage(bid, "product", file) : null;
  const url = storeImageUrl(key, (process.env.APP_URL ?? "").replace(/\/+$/, ""));
  let unused: string | null = null;
  try {
    await db.transaction(async (tx) => {
      const [p] = await tx.select({ old: s.products.imageUrl }).from(s.products).where(own).for("update");
      if (!p) throw new AppError("Product not found");
      await tx.update(s.products).set({ imageUrl: url, updatedAt: new Date() }).where(own);
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "product", entityId: productId, action: "updated", changes: { picture: url ? "changed" : "removed" } });
      if (p.old && keyOf(p.old)) {
        const [other] = await tx.select({ id: s.products.id }).from(s.products).where(and(eq(s.products.businessId, bid), eq(s.products.imageUrl, p.old), ne(s.products.id, productId))).limit(1);
        if (!other) unused = keyOf(p.old);
      }
    });
  } catch (e) { await dropStoreImages(bid, [key]); throw e; }
  await dropStoreImages(bid, [unused]);
  return { url };
}
