import { drawnIcon } from "@/lib/qr-menu/icon";
import { guestShop } from "@/lib/services/qr-menu-public";
import { readStoreImage } from "@/lib/store/images";

/** The installed menu's icon: the shop's own, or a bowl drawn in the shop's colours. */
export const dynamic = "force-dynamic";
const SIZES = new Set([180, 192, 512]);

export async function GET(_req: Request, { params }: { params: Promise<{ token: string; size: string }> }) {
  const { token, size } = await params;
  const shop = SIZES.has(Number(size)) ? await guestShop(token) : null;
  if (!shop) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const headers = { "content-type": "image/png", "cache-control": "public, max-age=3600", "x-content-type-options": "nosniff" };
  const own = shop.settings.iconKey ? await readStoreImage(shop.settings.iconKey).catch(() => null) : null;
  return own ? new Response(own.body, { headers }) : new Response(new Uint8Array(drawnIcon(Number(size), shop.settings.colors.header)), { headers });
}
