import { can } from "@/lib/auth/session";
import { PAGE_SIZE, str, type SPRec } from "@/lib/list-params";
import { offersPage } from "@/lib/services/list-actions";
import { countAudience, listOffers } from "@/lib/services/offers";
import { pushKeys } from "@/lib/services/push";
import { qrMenuSettings } from "@/lib/qr-menu/rules";
import { Alert, EmptyState, LinkButton, PageHeader, SidePanel } from "@/components/ui";
import { OfferForm, OffersTable } from "@/components/qr-menu/Offers";
import { qrGate } from "../gate";

export const dynamic = "force-dynamic";
const BASE = "/qr-menu/offers";

/** docs/41 §8 — messages to guests who agreed to offers: what was sent and how it went; `?new=1` writes one. */
export default async function QrOffersPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const g = await qrGate("Offers");
  if (!g.ok) return g.block;
  if (!can(g.session, "qr_menu.offers")) return <div className="flex flex-col gap-3"><PageHeader title="Offers" /><Alert tone="info">Your role can&apos;t send offers. An admin can allow it in Settings › Roles (QR menu).</Alert></div>;
  const b = g.session.business!, menu = qrMenuSettings(b.settings as Record<string, unknown> | null);
  const [sp, list, agreed, keys] = await Promise.all([searchParams, listOffers(g.session, { page: 1, pageSize: PAGE_SIZE }), countAudience(g.session, { who: "all", days: 1 }), pushKeys()]);
  const asks = menu.order.notify && menu.order.offers;
  const add = keys && <LinkButton href={`${BASE}?new=1`} scroll={false} variant="primary" hotkey="F2" data-hotkey="new">+ New offer</LinkButton>;
  return (
    <div className="flex flex-col gap-1">
      <PageHeader title="Offers" subtitle={`${agreed} ${agreed === 1 ? "guest has" : "guests have"} agreed to get offers`} actions={add || undefined} />
      {!keys && <Alert tone="info">Messages to phones aren&apos;t set up on this server yet.</Alert>}
      {keys && !asks && <Alert tone="info">Guests aren&apos;t asked about offers now. Switch on &quot;Ask to receive offers&quot; in QR menu settings.</Alert>}
      <OffersTable initial={list} loadMore={offersPage} empty={<EmptyState title="No offers yet" hint="After ordering, guests can tick “Also send me offers”. An offer goes only to them." />} />
      {keys && str(sp, "new") === "1" && <SidePanel title="New offer" subtitle="A message on the phones of guests who agreed" closeHref={BASE}><OfferForm shop={menu.shopName || b.name} closeHref={BASE} /></SidePanel>}
    </div>
  );
}
