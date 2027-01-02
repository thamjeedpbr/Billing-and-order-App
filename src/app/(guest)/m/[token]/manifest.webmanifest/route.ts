import { guestShop } from "@/lib/services/qr-menu-public";

/**
 * docs/41 §3a — one installable app per shop (the same `id` from every table's code), so two shops install as two
 * apps. It opens the menu's own address: a table is only ever taken from a scan. A shared link (§4a) installs as an app of
 * its own that opens the link again, so its prices, its agent and ordering stay.
 */
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const shop = await guestShop(token);
  if (!shop) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const { colors, iconKey, shopToken, tagline } = shop.settings, base = `/m/${shop.link ? token : shopToken ?? token}`;
  const icon = (size: number) => ({ src: `${base}/icon/${size}`, sizes: `${size}x${size}`, type: "image/png", purpose: "any" });
  return Response.json({
    id: shop.link ? base : `/m/shop/${shop.businessId}`, name: shop.name, short_name: shop.name.length > 14 ? shop.name.slice(0, 14).trim() : shop.name, ...(tagline ? { description: tagline } : {}),
    start_url: base, scope: "/m/", display: "standalone", theme_color: colors.header, background_color: colors.page,
    // an uploaded icon is one 512 px picture; the drawn one comes in both sizes
    icons: iconKey ? [icon(512)] : [icon(192), icon(512)],
  }, { headers: { "content-type": "application/manifest+json", "cache-control": "public, max-age=300" } });
}
