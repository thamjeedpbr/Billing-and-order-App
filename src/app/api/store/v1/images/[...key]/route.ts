import { isDesktop } from "@/lib/runtime";
import { readStoreImage } from "@/lib/store/images";

/**
 * docs/27 — the online store's pictures, public (an <img> can't send a store key). Only keys of the shape
 * `<business>/store/<kind>/<uuid>.<ext>` are served; a key is never reused, so the picture can be cached for good.
 */
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  if (isDesktop()) return new Response("Not found", { status: 404 });
  const { key } = await params;
  const file = await readStoreImage(key.map(decodeURIComponent).join("/"));
  if (!file) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(file.body, { headers: {
    "content-type": file.contentType, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff",
    "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin",
  } });
}
