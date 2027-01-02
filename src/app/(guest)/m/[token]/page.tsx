import "@/components/qr-menu/guest.css";
import { cookies, headers } from "next/headers";
import type { Metadata, Viewport } from "next";
import { GuestPage } from "@/components/qr-menu/GuestPage";
import { meCookie, readMe } from "@/lib/qr-menu/me";
import { guestPage, guestShop } from "@/lib/services/qr-menu-public";
import { allow, clientIp } from "@/lib/rate-limit";

/**
 * docs/41 — the public menu a guest opens by scanning a table's code (`/m/<business>-<random>`), no login. Shows only
 * what the shop put on its public menu. `src/proxy.ts` gives this page a policy that refuses any script but its own.
 */
export const dynamic = "force-dynamic";
type Params = { params: Promise<{ token: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { token } = await params;
  const shop = await guestShop(token);
  if (!shop) return { title: "Menu", description: null, robots: { index: false, follow: false } };
  return {
    title: `${shop.name} menu`, description: shop.settings.tagline || `The menu of ${shop.name}`, robots: { index: false, follow: false }, referrer: "strict-origin",
    manifest: `/m/${token}/manifest.webmanifest`, icons: { icon: `/m/${token}/icon/192`, apple: `/m/${token}/icon/180` },
    appleWebApp: { capable: true, title: shop.name, statusBarStyle: "default" }, formatDetection: { telephone: false },
  };
}
export async function generateViewport({ params }: Params): Promise<Viewport> {
  const shop = await guestShop((await params).token);
  return { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: shop?.settings.colors.header ?? "#ffffff" };
}

const Message = ({ title, text }: { title: string; text: string }) => <div className="qm-root is-page"><div className="qm-message"><h1>{title}</h1><p>{text}</p></div></div>;

export default async function MenuPage({ params }: Params) {
  const { token } = await params;
  // everyone on the shop's Wi-Fi shares one address, so this only stops a flood (docs/41 §9)
  if (!allow(`qr-menu:${await clientIp()}`, 600, 60_000)) return <Message title="Too many visits at once" text="Wait a minute, then open the menu again." />;
  const p = await guestPage(token, readMe((await cookies()).get(meCookie(token))?.value));
  if (!p) return <Message title="This code doesn't work any more" text="Please scan the code on your table again, or ask the staff." />;
  if (p.kind === "closed" && p.why === "link") return <Message title={p.shop ?? "Menu"} text="This link is switched off for now. Please ask the shop." />;
  if (p.kind === "closed") return p.why === "table" ? <Message title={p.shop ?? "Menu"} text="This table's code is switched off for now. Please ask the staff." /> : <Message title="The menu isn't available right now" text="Please ask the staff." />;
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return <>
    {/* Chrome may offer to install before the page is ready: keep the offer for our button */}
    <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: `addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__qmInstall=e;dispatchEvent(new Event("qm-install"))})` }} />
    <GuestPage menu={p.menu} table={p.table} link={p.link} token={p.token} businessId={p.businessId} install={p.install} order={p.order} me={p.me} tz={p.tz} />
  </>;
}
