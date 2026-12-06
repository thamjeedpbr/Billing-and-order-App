import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { Card, PageHeader } from "@/components/ui";
import { isDesktop } from "@/lib/runtime";
import { lanUrls, qrSvg } from "@/lib/desktop/lan";

/**
 * Settings › Shop Wi-Fi (desktop app only, docs/18 §B2): the address other devices on the shop Wi-Fi open to use this PC
 * — tablets, other counters, the TV — with a QR code to scan, and what to set up so the address keeps working.
 */
export const dynamic = "force-dynamic";
export default async function ShopWifiPage() {
  await requirePermission("settings.business");
  if (!isDesktop()) notFound();
  const urls = await lanUrls();
  const qrs = await Promise.all(urls.map((u) => qrSvg(u)));
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Shop Wi-Fi" subtitle="Use this PC from tablets, other PCs, phones and the TV on the same Wi-Fi" />
      {urls.length === 0 ? (
        <Card className="flex flex-col gap-2">
          <h2 className="font-bold">Sharing is off</h2>
          <p className="text-[13px]">Turn it on in the app menu: <b>This PC › Share on shop Wi-Fi (hub)</b>. The app restarts, then this page shows the address and a QR code.</p>
          <p className="text-[12px] text-ink-soft">Not connected to any network? Connect this PC to the shop Wi-Fi (or a cable to the router) first.</p>
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {urls.map((u, i) => (
            <Card key={u} className="flex flex-col items-center gap-2 sm:flex-row sm:items-center sm:gap-5">
              {/* the SVG comes from the qrcode library on this server */}
              <div className="w-44 shrink-0" dangerouslySetInnerHTML={{ __html: qrs[i]! }} />
              <div>
                <div className="text-[12px] text-ink-soft">Open on the other device (Chrome / Edge), or scan</div>
                <div className="select-all font-mono text-[22px] font-bold">{u}</div>
                <p className="mt-1 text-[12.5px] text-ink-soft">Staff sign in with their username + PIN or email + password. Everything is saved on this PC, so it works without internet.</p>
              </div>
            </Card>
          ))}
          <Card className="flex flex-col gap-1.5 text-[13px]">
            <h2 className="font-bold">TV and kitchen screens</h2>
            <p>Open <Link href="/kitchen/screens" className="text-brand hover:underline">Kitchen › Display screens</Link>: each screen has <b>Copy link</b> and <b>QR</b> with this PC&apos;s Wi-Fi address. Open it on the TV browser (smart TV, Fire Stick, Android box) and make it full-screen.</p>
          </Card>
          <Card className="flex flex-col gap-1.5 text-[13px]">
            <h2 className="font-bold">So it keeps working</h2>
            <ul className="list-disc pl-5">
              <li><b>Windows:</b> when Windows Firewall asks the first time, click <b>Allow</b> with <b>Private networks</b> ticked. Missed it? Windows Security › Firewall › Allow an app › tick “Quikpair ERP” (or “Billing &amp; Orders” on older versions) for Private.</li>
              <li><b>Keep the address fixed:</b> in the Wi-Fi router, reserve this address for this PC (“DHCP reservation” / “static lease”) — otherwise it can change after a router restart and the TV and tablets lose the link.</li>
              <li><b>Keep this PC on:</b> turn off sleep (Windows Settings › System › Power › Sleep: Never). If it is off, the other devices can&apos;t bill.</li>
              <li>All devices on the <b>same Wi-Fi</b> — a guest network usually blocks devices from seeing each other.</li>
            </ul>
          </Card>
        </div>
      )}
    </div>
  );
}
