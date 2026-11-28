import Link from "next/link";
import { can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { Card } from "@/components/ui";
import { money } from "@/lib/format";
import { usedDevicesWidgetData } from "@/lib/services/used-devices-reports";

/**
 * Dashboard card "Used phones" (docs/25 M4): in stock now (listed / in repair), stock value, sold this month and its
 * profit. An async server component — wrap it in <Suspense>. Renders nothing when the module is off or the user can't
 * see used phones. Money figures need `used_devices.view_buy_price`.
 */
// one figure on the card (module scope: a component made during render remounts every time)
const Tile = ({ label, value, hint, href }: { label: string; value: string; hint?: string; href?: string }) => {
  const body = <><div className="text-[12px] text-ink-soft">{label}</div><div className="text-[18px] font-bold leading-tight text-ink">{value}</div>{hint && <div className="text-[12px] text-ink-soft">{hint}</div>}</>;
  return href ? <Link href={href} className="rounded-lg border border-line-soft p-2 hover:border-accent">{body}</Link> : <div className="rounded-lg border border-line-soft p-2">{body}</div>;
};

export async function UsedDevicesWidget({ session }: { session: Session }) {
  if (!session.business?.enabledModules?.used_devices || !can(session, "used_devices.view")) return null;
  const d = await usedDevicesWidgetData(await getDb(), session);
  const sym = session.business.currencySymbol;
  const reports = can(session, "used_devices.report");
  return (
    <Card>
      <div className="gbox-title flex items-center justify-between gap-2">
        <span>Used devices</span>
        <Link href={reports ? "/reports/used-devices" : "/used-devices"} className="text-[13px] font-semibold normal-case tracking-normal text-accent hover:underline">{reports ? "Reports" : "Open"}</Link>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Tile label="In stock" value={String(d.inStock)} hint={`${d.listed} listed${d.inRepair ? ` · ${d.inRepair} in repair` : ""}`} href="/used-devices" />
        <Tile label="Stock value" value={d.value != null ? money(d.value, sym) : "—"} hint={d.oldest ? `Oldest ${d.oldest} days` : undefined} href={reports ? "/reports/used-devices?view=stock" : undefined} />
        <Tile label="Sold this month" value={String(d.soldThisMonth)} hint={money(d.salesThisMonth, sym)} href={reports ? "/reports/used-devices?view=profit" : "/used-devices?tab=sold"} />
        <Tile label="Profit this month" value={d.profitThisMonth != null ? money(d.profitThisMonth, sym) : "—"} hint="Before tax, after cost" href={reports ? "/reports/used-devices?view=profit" : undefined} />
      </div>
    </Card>
  );
}
