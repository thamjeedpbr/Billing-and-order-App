import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { EmptyState, LinkButton, LinkTabs, PageHeader, SearchBox, TableSkeleton, Toolbar } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str } from "@/lib/list-params";
import { listDevices, tabCounts, TABS, type Tab } from "@/lib/services/used-devices";
import { usedDevicesPage } from "./actions";
import { UsedDeviceTable } from "@/components/used-devices/UsedDeviceTable";

/** Used phones (modules/used-devices.md §2): tabs with counts, search by IMEI / model / seller mobile. URL: tab · q. */
const LABEL: Record<Tab, string> = { in_stock: "In stock", not_listed: "Not listed", in_repair: "In repair", sold: "Sold", returned: "Returned / cancelled" };

export default async function UsedDevicesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("used_devices.view");
  const sp = await searchParams;
  const q = str(sp, "q").slice(0, 80);
  const tabRaw = str(sp, "tab", "in_stock");
  const tab: Tab = (TABS as readonly string[]).includes(tabRaw) ? (tabRaw as Tab) : "in_stock";
  const link = linker("/used-devices", { q, tab }, { tab: "in_stock" });
  const counts = await tabCounts(await getDb(), session);
  return (
    <div>
      <PageHeader
        title="Used phones"
        subtitle="Second-hand phones you bought: refurbish, list and sell them by IMEI"
        actions={<>
          {can(session, "used_devices.report") && <LinkButton href="/used-devices/reports">Reports</LinkButton>}
          {can(session, "used_devices.kyc_register") && <LinkButton href="/used-devices/register">Buy register</LinkButton>}
          {can(session, "used_devices.settings") && <LinkButton href="/settings/used-devices">Settings</LinkButton>}
          {can(session, "used_devices.buy") && <LinkButton href="/used-devices/buy" variant="primary" hotkey="F2" data-hotkey="new"><Icon name="plus" className="h-4 w-4" />Buy a phone</LinkButton>}
        </>}
      />
      <Toolbar>
        <form className="flex items-center gap-2">
          <SearchBox defaultValue={q} placeholder="IMEI, model, UD no. or seller mobile" className="w-80" hidden={{ tab: tab !== "in_stock" ? tab : undefined }} />
        </form>
        {q && <LinkButton href={link({ q: "" })} variant="ghost">Clear</LinkButton>}
        <LinkTabs label="Status" value={tab} href={(v) => link({ tab: v })} tabs={TABS.map((t) => ({ value: t, label: `${LABEL[t]} (${counts[t]})` }))} />
      </Toolbar>
      <Suspense key={`${tab}:${q}`} fallback={<TableSkeleton cols={8} />}>
        <Grid session={session} tab={tab} q={q} />
      </Suspense>
    </div>
  );
}

async function Grid({ session, tab, q }: { session: Session; tab: Tab; q: string }) {
  const list = await listDevices(await getDb(), session, { tab, q });
  return (
    <UsedDeviceTable initial={list} loadMore={usedDevicesPage.bind(null, { tab, q })} sym={session.business!.currencySymbol} showCost={can(session, "used_devices.view_buy_price")}
      empty={<EmptyState title={q ? "Nothing matches" : tab === "in_stock" ? "No used phones in stock" : `Nothing in “${LABEL[tab]}”`} hint={q ? "Check the IMEI or clear the search." : "Press F2 to buy a phone from a customer."} />} />
  );
}
