import Link from "next/link";
import { headers } from "next/headers";
import { Badge, Card, LinkButton, PageHeader, Stat, STAT_STRIP } from "@/components/ui";
import { can } from "@/lib/auth/session";
import { listProductListings, productListingCounts, storeOverview } from "@/lib/services/store";
import { listStoreKeys } from "@/lib/services/store-keys";
import { onlinePayStatus } from "@/lib/services/online-pay-settings";
import { fmtDate } from "@/lib/format";
import { StoreSwitch } from "@/components/store/StoreSwitch";
import { showMoney } from "@/components/store/show-money";
import { storeGate } from "./gate";

export const dynamic = "force-dynamic";

/** docs/27 — Online store overview (mock-up docs/mockups/online-store.html, screen 1): is the shop front ready, and what does it show today. */
export default async function StoreOverviewPage() {
  const g = await storeGate("Online store", "ecommerce.view");
  if (!g.ok) return g.block;
  const { session } = g;
  const canKeys = can(session, "ecommerce.keys");
  const [o, offers, keys, counts, rzp] = await Promise.all([
    storeOverview(session),
    listProductListings(session, { show: "offers", pageSize: 5 }),
    canKeys ? listStoreKeys(session) : Promise.resolve(null),
    productListingCounts(session),
    onlinePayStatus(session.business!.id),
  ]);
  const st = o.settings;
  const sym = session.business!.currencySymbol;
  const tz = session.business!.timeZone;
  const live = keys?.filter((k) => !k.revokedAt && k.mode === "live").length ?? 0;
  const test = keys?.filter((k) => !k.revokedAt && k.mode === "test").length ?? 0;
  const calls = keys?.reduce((a, k) => a + Number(k.callsCount), 0) ?? 0;
  const h = await headers();
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "") || `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const manage = can(session, "ecommerce.settings");

  const delivery = [st.delivery.enabled && `Delivery${st.delivery.charge ? ` ${showMoney(sym, st.delivery.charge)}` : " free"}${st.delivery.freeAbove ? `, free above ${showMoney(sym, st.delivery.freeAbove)}` : ""}`, st.pickup.enabled && "Pickup on"].filter(Boolean).join(" · ");
  const pays = [rzp.live && rzp.onCheckout && "Online (Razorpay)", st.payments.cod && "Cash on delivery", st.payments.payAtPickup && "Pay at pickup"].filter(Boolean).join(" · ");
  const ready: Array<{ done: boolean; title: string; sub: string; href?: string; link: string; perm?: boolean }> = [
    { done: o.products > 0, title: "Products added", sub: o.products ? `${o.products} shown on the shop front` : "None yet: add the products to sell online", href: "/store/products", link: "Online products" },
    { done: !!o.location, title: o.location ? `Stock from ${o.location.name}` : "Stock from", sub: "\"In stock\" on the shop front counts this location's free stock", href: "/store/settings", link: "Change", perm: manage },
    { done: !!delivery, title: "Delivery or pickup", sub: delivery || "Switch on delivery, pickup or both", href: "/store/settings", link: "Change", perm: manage },
    { done: !!pays, title: "How customers pay", sub: pays || "Allow at least one way to pay", href: "/store/settings", link: "Change", perm: manage },
    ...(keys ? [{ done: live > 0, title: "A live key for your website or app", sub: live ? `${live} live key${live > 1 ? "s" : ""}${test ? ` · ${test} test` : ""}` : test ? `Only ${test === 1 ? "a test key" : `${test} test keys`} so far` : "No key yet: make one for your developer", href: "/store/keys", link: "API keys" }] : []),
  ];
  const doneCount = ready.filter((r) => r.done).length + (st.live ? 1 : 0);

  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Online store" subtitle="Your website or app shows these products, prices and banners."
        actions={<>{manage && <LinkButton href="/store/settings">Store settings</LinkButton>}{manage && <StoreSwitch settings={st} />}</>} />
      <div className="-mt-1 flex items-center gap-2">{st.live ? <Badge tone="blue">The store is on</Badge> : <Badge>The store is off</Badge>}
        {!st.live && <span className="text-[13px] text-ink-soft">Live keys answer only when it is on. Test keys work now, so your developer can build with real data.</span>}</div>
      <div className={`grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6 ${STAT_STRIP}`}>
        <Stat label="Products online" value={o.products} hint={`${o.hidden} hidden`} href="/store/products" tone="blue" />
        <Stat label="On offer today" value={o.offers} hint={o.ending ? `${o.ending} end this week` : undefined} href="/store/products?show=offers" tone="blue" />
        <Stat label="Out of stock online" value={o.outOfStock} hint={o.location ? `at ${o.location.name}` : undefined} href="/store/products?show=out" tone={o.outOfStock ? "red" : "neutral"} />
        <Stat label="Categories shown" value={o.categories} hint={`of ${o.allCategories}`} href="/store/categories" />
        <Stat label="Banners live" value={o.banners} href="/store/banners" />
        {keys ? <Stat label="API calls" value={calls.toLocaleString("en-IN")} hint="all keys, so far" href="/store/keys" /> : <Stat label="Featured" value={counts.featured} hint="on the home page" href="/store/products?show=featured" />}
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <h2>Get ready <span className="ml-1 text-[12.5px] font-normal text-ink-soft">{doneCount} of {ready.length + 1} done</span></h2>
          <ul className="divide-y divide-line-soft">
            {ready.map((r) => (
              <li key={r.title + r.link} className="flex items-center gap-3 py-2">
                {r.done ? <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-accent text-[12px] font-bold text-white">✓</span> : <span className="h-5 w-5 shrink-0 rounded-full border-[1.5px] border-line" />}
                <div className="min-w-0 flex-1"><b className="font-semibold">{r.title}</b><div className="truncate text-[12.5px] text-ink-soft">{r.sub}</div></div>
                {r.href && r.perm !== false && <Link href={r.href} className="shrink-0 text-[13.5px] font-semibold text-brand">{r.link}</Link>}
              </li>
            ))}
            <li className="flex items-center gap-3 py-2">
              {st.live ? <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-accent text-[12px] font-bold text-white">✓</span> : <span className="h-5 w-5 shrink-0 rounded-full border-[1.5px] border-line" />}
              <div className="min-w-0 flex-1"><b className="font-semibold">{st.live ? "The store is on" : "Switch the store on"}</b><div className="text-[12.5px] text-ink-soft">Live keys answer only when the store is on</div></div>
              {manage && <StoreSwitch settings={st} small />}
            </li>
          </ul>
        </Card>
        <div className="flex flex-col gap-3">
          <Card>
            <h2>On offer now {offers.total > 0 && <Link href="/store/products?show=offers" className="ml-auto text-[13px] font-medium text-accent">All offers</Link>}</h2>
            {offers.rows.length === 0 ? <p className="py-2 text-[13.5px] text-ink-soft">No offers. Open a product in Online products to give it one.</p> : (
              <table className="dt w-full text-[13.5px]">
                <thead><tr><th className="text-left">Product</th><th className="text-right">Price</th><th className="text-right">Online</th><th className="text-left">Until</th></tr></thead>
                <tbody>{offers.rows.map((r) => (
                  <tr key={r.id}><td><Link href={`/store/products?open=${r.id}`} className="font-medium text-brand">{r.title || r.name}</Link></td>
                    <td className="text-right tabular-nums">{showMoney(sym, r.price)}</td>
                    <td className="text-right font-semibold text-accent tabular-nums">{r.offerKind === "percent" ? `${Number(r.offerValue)}% off` : ""}{r.offerKind === "percent" && r.offerPrice ? " · " : ""}{r.offerPrice ? showMoney(sym, r.offerPrice) : r.offerKind === "percent" ? "" : "not lower"}</td>
                    <td>{r.offerTo ? fmtDate(r.offerTo, tz) : "No end"}</td></tr>
                ))}</tbody>
              </table>
            )}
          </Card>
          <Card>
            <h2>For your developer</h2>
            <div className="flex flex-col gap-2 text-[13.5px]">
              <div className="flex items-center gap-2"><span className="w-28 shrink-0 font-semibold">API address</span><code className="min-w-0 flex-1 truncate rounded-md border border-line bg-zebra px-2.5 py-1.5 font-mono text-[13px]">{origin}/api/store/v1</code></div>
              <p className="text-ink-soft">The full description (OpenAPI) is at <a href="/api/store/v1/openapi.json" target="_blank" className="font-mono text-brand">/api/store/v1/openapi.json</a>. Each call sends a key from {canKeys ? <Link href="/store/keys" className="text-brand">API keys</Link> : "API keys (owner or admin)"} in the <span className="font-mono">X-Store-Key</span> header.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
