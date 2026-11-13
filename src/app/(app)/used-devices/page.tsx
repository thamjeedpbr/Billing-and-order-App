import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { Button, EmptyState, LinkButton, LinkTabs, PageHeader, Select, TableSkeleton, Toolbar } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, num, str } from "@/lib/list-params";
import { cleanDeviceFilter, deviceFilterOptions, listDevices, tabCounts, TABS, type DeviceFilter, type Tab } from "@/lib/services/used-devices";
import { usedDeviceSettings } from "@/lib/services/used-devices-config";
import { usedDevicesPage } from "./actions";
import { UsedDeviceTable } from "@/components/used-devices/UsedDeviceTable";
import { UsedSearch } from "@/components/used-devices/UsedSearch";
import { paymentOptions } from "@/lib/services/purchase-options";

/**
 * Used phones (modules/used-devices.md §2): tabs with counts, search by IMEI / model / UD no. / seller or buyer name or
 * mobile, filters for brand, grade, days in stock, asking price, shop, seller paid / part / unpaid and buyer owes /
 * part / paid. URL: tab · q · brand · grade · days · min · max · loc · sellerPay · buyerPay (an old `due=1` = seller
 * still due).
 */
const LABEL: Record<Tab, string> = { in_stock: "In stock", not_listed: "Not listed", in_repair: "In repair", sold: "Sold", returned: "Returned / cancelled" };

export default async function UsedDevicesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("used_devices.view");
  const sp = await searchParams;
  const f = cleanDeviceFilter({ tab: str(sp, "tab", "in_stock"), q: str(sp, "q"), brand: num(sp, "brand"), grade: str(sp, "grade") || null, days: num(sp, "days"), priceMin: num(sp, "min"), priceMax: num(sp, "max"), loc: num(sp, "loc"), due: str(sp, "due"), sellerPay: str(sp, "sellerPay"), buyerPay: str(sp, "buyerPay") });
  const { tab } = f; const q = f.q ?? "";
  const cur = { q, tab, brand: f.brand, grade: f.grade, days: f.days, min: f.priceMin, max: f.priceMax, loc: f.loc, sellerPay: f.sellerPay ?? "", buyerPay: f.buyerPay ?? "" };
  const link = linker("/used-devices", cur, { tab: "in_stock" });
  const db = await getDb();
  const [counts, opts] = await Promise.all([tabCounts(db, session), deviceFilterOptions(db, session)]);
  const grades = usedDeviceSettings(session.business!.settings).grades;
  const filtered = !!(q || f.brand || f.grade || f.days || f.priceMin || f.priceMax || f.loc || f.sellerPay || f.buyerPay);
  const seeSeller = can(session, "used_devices.view_seller") || can(session, "used_devices.buy");
  const sel = "!h-[30px] !w-auto";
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
        <form className="flex flex-wrap items-center gap-1.5">
          {tab !== "in_stock" && <input type="hidden" name="tab" value={tab} />}
          <UsedSearch defaultValue={q} />
          <Select name="brand" defaultValue={f.brand ?? ""} className={sel}><option value="">Any brand</option>{opts.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
          <Select name="grade" defaultValue={f.grade ?? ""} className={sel}><option value="">Any grade</option>{grades.map((g) => <option key={g.grade} value={g.grade}>{g.grade} · {g.label}</option>)}</Select>
          <Select name="days" defaultValue={f.days ?? ""} className={sel}><option value="">Any age</option>{[15, 30, 60, 90].map((d) => <option key={d} value={d}>{d}+ days in stock</option>)}</Select>
          <input name="min" type="number" min={0} step="any" defaultValue={f.priceMin ?? ""} placeholder="Price from" className="h-[30px] w-24 rounded border border-line bg-white px-2 text-[13px] focus:border-brand focus:outline-none" />
          <input name="max" type="number" min={0} step="any" defaultValue={f.priceMax ?? ""} placeholder="to" className="h-[30px] w-20 rounded border border-line bg-white px-2 text-[13px] focus:border-brand focus:outline-none" />
          {opts.locations.length > 1 && <Select name="loc" defaultValue={f.loc ?? ""} className={sel}><option value="">All shops</option>{opts.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select>}
          {seeSeller && <Select name="sellerPay" defaultValue={f.sellerPay ?? ""} className={sel} aria-label="Seller payment"><option value="">Seller: any</option><option value="unpaid">Seller unpaid</option><option value="part">Seller part paid</option><option value="paid">Seller paid</option>{f.sellerPay === "due" && <option value="due">Seller still due</option>}</Select>}
          <Select name="buyerPay" defaultValue={f.buyerPay ?? ""} className={sel} aria-label="Buyer payment"><option value="">Buyer: any</option><option value="owes">Buyer owes</option><option value="part">Buyer part paid</option><option value="paid">Buyer paid</option></Select>
          <Button type="submit" variant="secondary">Find</Button>
        </form>
        {filtered && <LinkButton href={link({ q: "", brand: "", grade: "", days: "", min: "", max: "", loc: "", sellerPay: "", buyerPay: "" })} variant="ghost">Clear</LinkButton>}
        <LinkTabs label="Status" value={tab} href={(v) => link({ tab: v })} tabs={TABS.map((t) => ({ value: t, label: `${LABEL[t]} (${counts[t]})` }))} />
      </Toolbar>
      <Suspense key={JSON.stringify(cur)} fallback={<TableSkeleton cols={8} />}>
        <Grid session={session} f={f} filtered={filtered} />
      </Suspense>
    </div>
  );
}

async function Grid({ session, f, filtered }: { session: Session; f: DeviceFilter; filtered: boolean }) {
  const canCollect = can(session, "sale.add_payment");
  const [list, pay] = await Promise.all([listDevices(await getDb(), session, f), can(session, "used_devices.buy") || canCollect ? paymentOptions(session) : null]);
  const { tab } = f; const q = filtered;
  return (
    <UsedDeviceTable initial={list} loadMore={usedDevicesPage.bind(null, { ...f })} sym={session.business!.currencySymbol}
      can={{ seller: can(session, "used_devices.view_seller"), cost: can(session, "used_devices.view_buy_price"), paySeller: can(session, "used_devices.buy"), collect: canCollect, edit: can(session, "used_devices.edit"), slip: can(session, "used_devices.view_seller") || can(session, "used_devices.buy") }}
      showBuyer={tab === "sold" || !!f.buyerPay}
      sellerMethods={(pay?.methods ?? []).filter((m) => m.kind !== "credit" && m.allowedInPurchase !== false).map((m) => ({ id: m.id, name: m.name }))}
      payment={canCollect && pay ? pay : undefined}
      empty={<EmptyState title={q ? "Nothing matches" : tab === "in_stock" ? "No used phones in stock" : `Nothing in “${LABEL[tab]}”`} hint={q ? "Check the IMEI or clear the search and filters." : "Press F2 to buy a phone from a customer."} />} />
  );
}
