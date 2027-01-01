import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { Card, LinkTabs, PageHeader } from "@/components/ui";
import { getDb } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";
import { lanInterfaces, lanUrls, qrSvg } from "@/lib/desktop/lan";
import { approvalMode, hubHistory, hubNow, listDevices, portReachable, readProbe } from "@/lib/desktop/hub";
import { hubAlerts, networkChecks, type OffPcInfo, type SyncInfo } from "@/lib/desktop/hub-checks";
import { ShopPcHealth } from "@/components/settings/shop-pc/ShopPcHealth";
import { ShopPcDevices } from "@/components/settings/shop-pc/ShopPcDevices";
import { ShopPcNetwork } from "@/components/settings/shop-pc/ShopPcNetwork";

/**
 * Settings › Shop PC (docs/18 §7h, mock-up docs/mockups/shop-pc-dashboard.html) — on the shop PC itself (the desktop
 * app sharing on Wi-Fi): how the PC is doing, the devices on its Wi-Fi (approve, turn off, turn back on), and why a
 * counter might not find it.
 */
export const dynamic = "force-dynamic";
const TABS = ["health", "devices", "network"] as const;
type Tab = (typeof TABS)[number];

export default async function ShopPcPage({ searchParams }: { searchParams: Promise<{ tab?: string; h?: string }> }) {
  const session = await requirePermission("settings.shop_pc");
  if (!isDesktop()) notFound();
  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(sp.tab ?? "") ? (sp.tab as Tab) : "health";
  const sharing = process.env.HOSTNAME === "0.0.0.0";
  const biz = session.business!.id;
  const sql = (await getDb()).$client;
  const devices = await listDevices(sql, biz);
  const waiting = devices.filter((d) => d.status === "pending").length;
  const tabs = <LinkTabs label="Shop PC" value={tab} href={(v) => `/settings/shop-pc?tab=${v}`}
    tabs={[{ value: "health", label: "Health" }, { value: "devices", label: "Devices", count: waiting || undefined }, { value: "network", label: "Network" }]} />;
  const header = <PageHeader title="Shop PC" subtitle="This PC runs the shop's database. Counters, tablets and the TV work through it." tabs={tabs} />;

  if (!sharing && tab !== "network") return (
    <div>{header}
      <Card className="flex flex-col gap-2">
        <h2 className="font-bold">This PC isn&apos;t shared on the shop Wi-Fi</h2>
        <p className="text-[13px]">Turn it on in the app menu: <b>This PC › Share on shop Wi-Fi (hub)</b>. The app restarts, then counters, tablets and the TV can use this PC and they show up here.</p>
      </Card>
    </div>
  );

  if (tab === "devices") return <div>{header}<ShopPcDevices devices={devices} mode={await approvalMode(sql)} /></div>;

  const probe = await readProbe();
  const port = Number(process.env.PORT ?? 3017);
  if (tab === "network") {
    const [ifaces, reach, urls] = await Promise.all([lanInterfaces(), sharing ? portReachable() : Promise.resolve([]), lanUrls()]);
    const addresses = ifaces.map((i) => i.address);
    return (
      <div>{header}
        <ShopPcNetwork pc={(await hubNow(sql, biz)).pc} port={port} urls={urls} qr={urls[0] ? await qrSvg(urls[0]) : null}
          ifaces={ifaces} probe={probe} checks={networkChecks({ sharing, port, probe, reach, addresses })} devices={devices} />
      </div>
    );
  }

  const hours = sp.h === "1" ? 1 : sp.h === "168" ? 168 : 24;
  const [now, history] = await Promise.all([hubNow(sql, biz), hubHistory(sql, biz, hours)]);
  let sync: SyncInfo = { on: false, ok: null, at: null, waiting: 0, error: null, conflicts: 0 };
  if (process.env.DESKTOP_SETUP !== "direct") {
    const { syncStatus } = await import("@/lib/sync/client");
    const s = await syncStatus(sql).catch(() => null);
    if (s?.last) sync = { on: true, ok: s.last.ok, at: s.last.at, waiting: s.last.waiting, error: s.last.error ?? null, conflicts: s.conflicts };
  }
  // copies off this PC (docs/38)
  let offPc: OffPcInfo | null = null;
  if (process.env.DESKTOP_SETUP !== "direct") {
    const o = await (await import("@/lib/services/pc-backup")).offPcState(biz).catch(() => null);
    if (o) offPc = { places: o.places, lastOkAt: o.lastOkAt?.getTime() ?? null };
  }
  return (
    <div>{header}
      <ShopPcHealth now={now} history={history} hours={hours} probe={probe} sync={sync} direct={process.env.DESKTOP_SETUP === "direct"}
        address={(await lanUrls())[0]?.replace(/^http:\/\//, "") ?? null} alerts={hubAlerts(now, probe, sync, waiting, now.at, offPc)} offPc={offPc} />
    </div>
  );
}
