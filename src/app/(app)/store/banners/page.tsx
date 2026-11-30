import { can, type Session } from "@/lib/auth/session";
import { Alert, EmptyState, LinkButton, PageHeader, SidePanel } from "@/components/ui";
import { listBanners, onlineProductNames, storePickLists } from "@/lib/services/store";
import { localNow } from "@/lib/store/rules";
import { num, str, type SPRec } from "@/lib/list-params";
import { BannerBoard, BannerForm } from "@/components/store/Banners";
import { bannerState, type BannerView } from "@/lib/store/banners";
import { storeGate } from "../gate";

export const dynamic = "force-dynamic";
const BASE = "/store/banners";

/** docs/27 — Banners (mock-up screen 5): `?edit=<id>` or `?new=1` opens the editor in the side panel. */
export default async function BannersPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const g = await storeGate("Banners", "ecommerce.view");
  if (!g.ok) return g.block;
  const { session } = g;
  const sp = await searchParams;
  const edit = num(sp, "edit"), isNew = str(sp, "new") === "1";
  const manage = can(session, "ecommerce.banners");
  const [banners, { categories }] = await Promise.all([listBanners(session), storePickLists(session)]);
  const products = await onlineProductNames(session, banners.filter((b) => b.linkType === "product").map((b) => Number(b.linkRef)));
  const today = localNow(session.business!.timeZone).date;
  const views: BannerView[] = banners.map((b) => ({ id: b.id, imageUrl: b.imageUrl, title: b.title, subtitle: b.subtitle, linkType: b.linkType as BannerView["linkType"], linkRef: b.linkRef, startsOn: b.startsOn, endsOn: b.endsOn, sortOrder: b.sortOrder, isActive: b.isActive }));
  const live = views.filter((b) => bannerState(b, today).live).length;
  const names = { categories: Object.fromEntries(categories.map((c) => [c.id, c.name])), products: Object.fromEntries(products.map((p) => [p.id, p.name])) };
  const nextOrder = (views.reduce((m, b) => Math.max(m, b.sortOrder), 0) || 0) + 10;

  return (
    <div className="flex flex-col gap-1">
      <PageHeader title="Banners" subtitle={`${live} live today · the slider at the top of your shop front (up to 20 show)`}
        actions={manage ? <LinkButton href={`${BASE}?new=1`} scroll={false} variant="primary" hotkey="F2" data-hotkey="new">+ New banner</LinkButton> : undefined} />
      {views.length === 0 ? <EmptyState title="No banners yet" hint="A banner is a wide picture at the top of the shop front: an offer, a new product, a notice." action={manage ? <LinkButton href={`${BASE}?new=1`} variant="primary">+ New banner</LinkButton> : undefined} />
        : <BannerBoard banners={views} today={today} names={names} canManage={manage} editHref={`${BASE}?edit=__ID__`} openId={edit} />}
      {manage && (isNew || edit) ? <Editor session={session} b={edit ? views.find((v) => v.id === edit) ?? null : null} missing={!!edit && !views.some((v) => v.id === edit)}
        nextOrder={nextOrder} categories={categories} products={products} today={today} /> : null}
    </div>
  );
}

function Editor({ b, missing, nextOrder, categories, products, today }: { session: Session; b: BannerView | null; missing: boolean; nextOrder: number; categories: Array<{ id: number; name: string; parentId: number | null }>; products: Array<{ id: number; name: string }>; today: string }) {
  if (missing) return <SidePanel title="Banner" closeHref={BASE}><Alert tone="error">That banner was deleted.</Alert></SidePanel>;
  return (
    <SidePanel title={b ? b.title || "Banner" : "New banner"} subtitle={b ? bannerState(b, today).label : "A wide picture at the top of the shop front"} closeHref={BASE}>
      <BannerForm key={b?.id ?? "new"} b={b} nextOrder={nextOrder} categories={categories} products={products} closeHref={BASE} />
    </SidePanel>
  );
}
