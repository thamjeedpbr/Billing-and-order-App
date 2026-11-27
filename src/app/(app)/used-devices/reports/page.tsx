import { Suspense } from "react";
import Link from "next/link";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { Badge, Button, EmptyState, Input, LinkButton, LinkTabs, PageHeader, Segmented, Select, Stat, TableSkeleton, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { linker, str } from "@/lib/list-params";
import { REPORT_PERIODS, reportRange, type ReportPeriod } from "@/components/used-devices/range";
import { STATUS_PILL } from "@/components/used-devices/status";
import { boughtSold, byBrand, marginSchemeSales, phonesReport, profitPerDevice, REPORT_STATUSES, usedDues, usedStock, type ReportStatus } from "@/lib/services/used-devices-reports";
import { UNDATED_VIEWS, USED_REPORT_VIEWS, type UsedReportView } from "@/lib/services/used-devices-report-table";

/**
 * Used-device reports (modules/used-devices.md §Reports): every phone bought (paid to sellers / collected from buyers),
 * seller and buyer dues, used stock and its age, profit per device, bought / sold by period, by brand / model,
 * margin-scheme sales for GST. URL: view · period (this_month · last_month · this_year · all · custom) · from · to
 * (custom, the shop's local days) · q · status. CSV and Print render the same figures (lib/reports pattern).
 */
const VIEWS = USED_REPORT_VIEWS;
type View = UsedReportView;

export default async function UsedDeviceReportsPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("used_devices.report");
  const sp = await searchParams;
  const { period, from, to } = reportRange(sp, session.business!.timeZone);
  const raw = str(sp, "view", "phones");
  const view: View = raw in VIEWS ? (raw as View) : "phones";
  const q = str(sp, "q").trim().slice(0, 80);
  const rawStatus = str(sp, "status");
  const status: ReportStatus | null = rawStatus in REPORT_STATUSES ? (rawStatus as ReportStatus) : null;
  const cur = { view, period, from: period === "custom" ? from : null, to: period === "custom" ? to : null, q, status };
  const link = linker("/used-devices/reports", cur, { view: "phones", period: "this_month" });
  const qs = (base: string) => { const u = link(); const i = u.indexOf("?"); return `${base}${i >= 0 ? u.slice(i) : view === "phones" ? "" : `?view=${view}`}`; };
  const dated = !UNDATED_VIEWS.includes(view);
  // dated views need a window; "all" = everything
  const winFrom = from ?? "2000-01-01", winTo = to ?? "2999-12-31";
  return (
    <div>
      <PageHeader title="Used device reports" subtitle="Stock and its age, profit per device, buying and selling, brands, margin-scheme GST"
        actions={<>
          {can(session, "used_devices.kyc_register") && <LinkButton href={from && to ? `/used-devices/register?from=${from}&to=${to}` : "/used-devices/register"}>Buy register (KYC)</LinkButton>}
          <LinkButton href="/used-devices">Used devices</LinkButton>
        </>} />
      <Toolbar>
        <LinkTabs label="Report" value={view} href={(v) => link({ view: v, q: v === "phones" || v === "dues" ? q : "", status: v === "phones" ? status : "" })} tabs={(Object.keys(VIEWS) as View[]).map((v) => ({ value: v, label: VIEWS[v] }))} />
      </Toolbar>
      <Toolbar>
        {dated && <div className="max-w-full overflow-x-auto whitespace-nowrap"><Segmented value={period} href={(v) => link({ period: v, from: v === "custom" ? from ?? "" : "", to: v === "custom" ? to ?? "" : "" })}
          options={(Object.keys(REPORT_PERIODS) as ReportPeriod[]).map((k) => ({ value: k, label: REPORT_PERIODS[k] }))} /></div>}
        <form className="flex flex-wrap items-center gap-1.5">
          <input type="hidden" name="view" value={view} />
          {dated && period !== "custom" && <input type="hidden" name="period" value={period} />}
          {dated && period === "custom" && <>
            <input type="hidden" name="period" value="custom" />
            <Input type="date" name="from" defaultValue={from ?? ""} aria-label="From date" className="!w-36" />
            <span className="text-[12px] text-ink-soft">to</span>
            <Input type="date" name="to" defaultValue={to ?? ""} aria-label="To date" className="!w-36" />
          </>}
          {(view === "phones" || view === "dues") && <Input type="search" name="q" defaultValue={q} placeholder="IMEI, model, UD / bill no., seller, buyer" className="!w-64" aria-label="Search" data-hotkey="search" />}
          {view === "phones" && <Select name="status" defaultValue={status ?? ""} className="!w-40" aria-label="Status"><option value="">All statuses</option>{(Object.keys(REPORT_STATUSES) as ReportStatus[]).map((k) => <option key={k} value={k}>{REPORT_STATUSES[k]}</option>)}</Select>}
          <Button type="submit" variant="secondary">Show</Button>
          {(q || status || period !== "this_month") && <LinkButton href={view === "phones" ? "/used-devices/reports" : `/used-devices/reports?view=${view}`} variant="ghost">Reset</LinkButton>}
        </form>
        <span className="ml-auto" />
        {can(session, "report.export") && <LinkButton href={qs("/used-devices/reports/export")} variant="secondary" prefetch={false}>Export CSV</LinkButton>}
        <Link href={qs("/used-devices/print/report")} target="_blank" className="inline-flex h-[30px] items-center rounded-md border border-line bg-white px-3 text-[13px] font-semibold hover:bg-zebra">Print</Link>
      </Toolbar>
      <Suspense key={JSON.stringify(cur)} fallback={<TableSkeleton cols={8} />}>
        {view === "phones" && <PhonesView session={session} from={from} to={to} q={q} status={status} />}
        {view === "dues" && <DuesView session={session} q={q} />}
        {view === "stock" && <StockView session={session} />}
        {view === "profit" && <ProfitView session={session} from={winFrom} to={winTo} />}
        {view === "period" && <PeriodView session={session} from={winFrom} to={winTo} />}
        {view === "brand" && <BrandView session={session} from={winFrom} to={winTo} />}
        {view === "margin" && <MarginView session={session} from={winFrom} to={winTo} />}
      </Suspense>
    </div>
  );
}

async function PhonesView({ session, from, to, q, status }: { session: Session; from: string | null; to: string | null; q: string; status: ReportStatus | null }) {
  const sym = session.business!.currencySymbol;
  const r = await phonesReport(await getDb(), session, { from, to, q, status });
  const seeSeller = can(session, "used_devices.view_seller");
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="Phones bought" value={String(r.totals.count)} hint={r.totals.bought != null ? `Worth ${fmt(r.totals.bought, sym)}` : undefined} />
        <Stat label="Paid to sellers" value={<Money v={r.totals.paidToSellers} sym={sym} />} hint={r.totals.sellerDue != null && Number(r.totals.sellerDue) > 0 ? `${fmt(r.totals.sellerDue, sym)} still to pay` : undefined} tone="amber" />
        <Stat label="Phones sold" value={String(r.totals.soldCount)} hint={`Sold for ${fmt(r.totals.sales, sym)}`} />
        <Stat label="Collected from buyers" value={fmt(r.totals.collectedFromBuyers, sym)} hint={Number(r.totals.buyerDue) > 0 ? `${fmt(r.totals.buyerDue, sym)} still owed` : undefined} tone="green" />
      </div>
      {r.truncated && <p className="text-[12.5px] text-ink-soft">Showing the latest 2,000 devices — narrow the dates or search.</p>}
      {r.rows.length === 0 ? <EmptyState title="No devices match" hint="Widen the period or clear the search and status." /> : (
        <Grid>
          <thead><tr><th>Bought</th><th>Phone</th><th className="w-28">Status</th>{seeSeller && <th>Seller</th>}<th className="text-right">Paid</th><th className="text-right">Seller due</th><th>Buyer</th><th className="text-right">Sold for</th><th className="text-right">Collected</th><th className="text-right">Buyer due</th><th className="text-right">Profit</th></tr></thead>
          <tbody>
            {r.rows.map((x) => (
              <tr key={x.serialId}>
                <td className="whitespace-nowrap">{fmtDate(x.boughtAt)}<div className="text-[12px] text-ink-soft">{x.docNo ?? "—"}</div></td>
                <td><Link href={`/used-devices/${x.serialId}`} className="font-semibold text-accent hover:underline">{phone(x)}</Link><div className="font-mono text-[12px] text-ink-soft">{x.imei}</div></td>
                <td><Badge tone={STATUS_PILL[x.status]?.tone ?? "neutral"}>{STATUS_PILL[x.status]?.label ?? x.status}</Badge></td>
                {seeSeller && <td>{x.sellerName ?? "—"}</td>}
                <td className="text-right"><Money v={x.paidToSeller} sym={sym} /></td>
                <td className={`text-right ${Number(x.sellerDue ?? 0) > 0 ? "font-semibold text-accent-2" : ""}`}><Money v={x.sellerDue} sym={sym} /></td>
                <td>{x.saleDocId ? <><Link href={`/sales/${x.saleDocId}`} className="text-accent hover:underline">{x.saleDocNo ?? `#${x.saleDocId}`}</Link><div className="text-[12px] text-ink-soft">{x.buyerName ?? "Walk-in"}</div></> : "—"}</td>
                <td className="text-right"><Money v={x.soldFor} sym={sym} /></td>
                <td className="text-right"><Money v={x.collected} sym={sym} /></td>
                <td className={`text-right ${Number(x.buyerDue ?? 0) > 0 ? "font-semibold text-stop" : ""}`}><Money v={x.buyerDue} sym={sym} /></td>
                <td className="text-right"><Money v={x.profit} sym={sym} /></td>
              </tr>
            ))}
          </tbody>
        </Grid>
      )}
    </div>
  );
}

async function DuesView({ session, q }: { session: Session; q: string }) {
  const sym = session.business!.currencySymbol;
  const r = await usedDues(await getDb(), session, q);
  const table = (rows: typeof r.sellers, seller: boolean) => rows.length === 0 ? <EmptyState title={seller ? "Nothing owed to sellers" : "No buyer owes anything"} /> : (
    <Grid>
      <thead><tr><th>Date</th><th>{seller ? "Buy" : "Bill"}</th><th>{seller ? "Seller" : "Buyer"}</th><th>Phone</th><th className="text-right">Total</th><th className="text-right">Paid</th><th className="text-right">Due</th><th className="w-16 text-right">Days</th></tr></thead>
      <tbody>
        {rows.map((x) => (
          <tr key={`${x.kind}-${x.docId}`}>
            <td className="whitespace-nowrap">{fmtDate(x.date)}</td>
            <td><Link href={`${seller ? "/purchases/" : "/sales/"}${x.docId}`} className="text-accent hover:underline">{x.docNo ?? `#${x.docId}`}</Link></td>
            <td>{x.contactId && x.name ? <Link href={`/contacts/${x.contactId}?as=${seller ? "supplier" : "customer"}`} className="font-medium text-accent hover:underline">{x.name}</Link> : x.name ?? (seller ? "—" : "Walk-in customer")}{x.mobile ? <div className="text-[12px] text-ink-soft">{x.mobile}</div> : null}</td>
            <td>{x.serialId ? <Link href={`/used-devices/${x.serialId}`} className="text-accent hover:underline">{x.phones}</Link> : x.phones}</td>
            <td className="text-right">{fmt(x.total, sym)}</td><td className="text-right">{fmt(x.paid, sym)}</td>
            <td className="text-right font-semibold">{fmt(x.due, sym)}</td>
            <td className={`text-right ${x.days > 30 ? "font-semibold text-stop" : ""}`}>{x.days}</td>
          </tr>
        ))}
      </tbody>
    </Grid>
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {r.canSeeSellers && <Stat label="We owe sellers" value={<Money v={r.totals.sellerDue} sym={sym} />} hint={`${r.totals.sellerCount} device${r.totals.sellerCount === 1 ? "" : "s"}`} tone="amber" />}
        <Stat label="Buyers owe us" value={fmt(r.totals.buyerDue, sym)} hint={`${r.totals.buyerCount} bill${r.totals.buyerCount === 1 ? "" : "s"}`} tone="red" />
      </div>
      {r.canSeeSellers && <><h2 className="font-semibold">Seller dues</h2>{table(r.sellers, true)}</>}
      <h2 className="font-semibold">Buyer dues</h2>
      {table(r.buyers, false)}
    </div>
  );
}

const Money = ({ v, sym }: { v: string | null | undefined; sym: string }) => <>{v == null ? "—" : fmt(v, sym)}</>;
const Grid = ({ children }: { children: React.ReactNode }) => <div className="overflow-x-auto rounded-[10px] border border-line bg-white"><table className="dt">{children}</table></div>;
const phone = (r: { brand: string | null; model: string | null; storage: string | null }) => [r.brand, r.model, r.storage].filter(Boolean).join(" ") || "—";

async function StockView({ session }: { session: Session }) {
  const sym = session.business!.currencySymbol;
  const r = await usedStock(await getDb(), session);
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="Phones with us" value={String(r.totals.count)} hint={`Average ${r.totals.avgDays} days`} />
        <Stat label="Stock value (cost)" value={<Money v={r.totals.value} sym={sym} />} tone="blue" />
        <Stat label="Asking total" value={fmt(r.totals.asking, sym)} />
        <Stat label="Expected profit" value={<Money v={r.totals.expectedProfit} sym={sym} />} tone="green" />
      </div>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {r.buckets.map((b) => <Stat key={b.label} label={b.label} value={String(b.count)} hint={b.value != null ? fmt(b.value, sym) : undefined} tone={b.label.startsWith("Over") && b.count ? "red" : "neutral"} />)}
      </div>
      {r.rows.length === 0 ? <EmptyState title="No used devices in stock" /> : (
        <Grid>
          <thead><tr><th>Phone</th><th>IMEI</th><th className="w-16">Grade</th><th className="w-28">Status</th><th className="w-20 text-right">Days</th><th className="text-right">Cost</th><th className="text-right">Asking</th><th className="text-right">Expected profit</th><th>Shop</th></tr></thead>
          <tbody>
            {r.rows.map((x) => (
              <tr key={x.serialId}>
                <td><Link href={`/used-devices/${x.serialId}`} className="font-semibold text-accent hover:underline">{phone(x)}</Link></td>
                <td className="font-mono text-[13px]">{x.imei}</td>
                <td>{x.grade ?? "—"}</td>
                <td><Badge tone={STATUS_PILL[x.status]?.tone ?? "neutral"}>{STATUS_PILL[x.status]?.label ?? x.status}</Badge>{x.status === "in_stock" && !x.listed ? <span className="ml-1 text-[12px] text-ink-soft">unlisted</span> : null}</td>
                <td className={`text-right ${x.days > 90 ? "font-semibold text-stop" : ""}`}>{x.days}</td>
                <td className="text-right"><Money v={x.cost} sym={sym} /></td>
                <td className="text-right"><Money v={x.askingPrice} sym={sym} /></td>
                <td className="text-right"><Money v={x.expectedProfit} sym={sym} /></td>
                <td>{x.location ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </Grid>
      )}
    </div>
  );
}

async function ProfitView({ session, from, to }: { session: Session; from: string; to: string }) {
  const sym = session.business!.currencySymbol;
  const r = await profitPerDevice(await getDb(), session, from, to);
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="Phones sold" value={String(r.totals.count)} hint={`Average ${r.totals.avgDays} days to sell`} />
        <Stat label="Sales (before tax)" value={fmt(r.totals.sales, sym)} />
        <Stat label="Cost (paid + refurbish)" value={<Money v={r.totals.cost} sym={sym} />} />
        <Stat label="Profit" value={<Money v={r.totals.profit} sym={sym} />} tone={Number(r.totals.profit ?? 0) >= 0 ? "green" : "red"} />
      </div>
      {r.rows.length === 0 ? <EmptyState title="No used devices sold in these dates" /> : (
        <Grid>
          <thead><tr><th>Sold</th><th>Phone</th><th>Bill</th><th className="text-right">Paid</th><th className="text-right">Refurbish</th><th className="text-right">Sold for</th><th className="text-right">Profit</th><th className="w-20 text-right">Margin</th><th className="w-16 text-right">Days</th></tr></thead>
          <tbody>
            {r.rows.map((x) => (
              <tr key={x.serialId}>
                <td>{fmtDate(x.soldAt)}</td>
                <td><Link href={`/used-devices/${x.serialId}`} className="font-semibold text-accent hover:underline">{phone(x)}</Link>{x.grade ? <span className="text-ink-soft"> · {x.grade}</span> : null}{x.marginScheme && <span className="ml-1"><Badge>Margin scheme</Badge></span>}<div className="font-mono text-[12px] text-ink-soft">{x.imei}</div></td>
                <td><Link href={`/sales/${x.saleDocId}`} className="text-accent hover:underline">{x.saleDocNo ?? `#${x.saleDocId}`}</Link>{x.customer ? <div className="text-[12px] text-ink-soft">{x.customer}</div> : null}</td>
                <td className="text-right"><Money v={x.buyPrice} sym={sym} /></td>
                <td className="text-right"><Money v={x.refurbish} sym={sym} /></td>
                <td className="text-right">{fmt(x.soldInc, sym)}<div className="text-[12px] text-ink-soft">{fmt(x.soldExc, sym)} before tax</div></td>
                <td className={`text-right font-semibold ${Number(x.profit ?? 0) < 0 ? "text-stop" : ""}`}><Money v={x.profit} sym={sym} /></td>
                <td className="text-right">{x.marginPct != null ? `${x.marginPct}%` : "—"}</td>
                <td className="text-right">{x.days}</td>
              </tr>
            ))}
          </tbody>
        </Grid>
      )}
    </div>
  );
}

async function PeriodView({ session, from, to }: { session: Session; from: string; to: string }) {
  const sym = session.business!.currencySymbol;
  const r = await boughtSold(await getDb(), session, from, to);
  if (!r.rows.length) return <EmptyState title="Nothing bought or sold in these dates" />;
  return (
    <Grid>
      <thead><tr><th>{r.byDay ? "Day" : "Month"}</th><th className="text-right">Bought</th><th className="text-right">Paid</th><th className="text-right">Sold</th><th className="text-right">Sales</th><th className="text-right">Profit</th></tr></thead>
      <tbody>
        {r.rows.map((x) => (
          <tr key={x.period}>
            <td>{r.byDay ? fmtDate(x.period) : new Date(`${x.period}T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" })}</td>
            <td className="text-right">{x.boughtCount}</td><td className="text-right"><Money v={x.boughtValue} sym={sym} /></td>
            <td className="text-right">{x.soldCount}</td><td className="text-right">{fmt(x.soldValue, sym)}</td><td className="text-right"><Money v={x.profit} sym={sym} /></td>
          </tr>
        ))}
      </tbody>
      <tfoot><tr className="font-semibold">
        <td>Total</td><td className="text-right">{r.totals.boughtCount}</td><td className="text-right"><Money v={r.totals.boughtValue} sym={sym} /></td>
        <td className="text-right">{r.totals.soldCount}</td><td className="text-right">{fmt(r.totals.soldValue, sym)}</td><td className="text-right"><Money v={r.totals.profit} sym={sym} /></td>
      </tr></tfoot>
    </Grid>
  );
}

async function BrandView({ session, from, to }: { session: Session; from: string; to: string }) {
  const sym = session.business!.currencySymbol;
  const rows = await byBrand(await getDb(), session, from, to);
  if (!rows.length) return <EmptyState title="No used devices in these dates" />;
  return (
    <Grid>
      <thead><tr><th>Brand</th><th>Model</th><th className="text-right">Bought</th><th className="text-right">Sold</th><th className="text-right">In stock</th><th className="text-right">Avg paid</th><th className="text-right">Avg sold for</th><th className="text-right">Avg profit</th><th className="text-right">Avg days to sell</th></tr></thead>
      <tbody>
        {rows.map((x) => (
          <tr key={`${x.brand}|${x.model}`}>
            <td className="font-semibold">{x.brand}</td><td>{x.model ?? "—"}</td>
            <td className="text-right">{x.bought}</td><td className="text-right">{x.sold}</td><td className="text-right">{x.inStock}</td>
            <td className="text-right"><Money v={x.avgBuy} sym={sym} /></td><td className="text-right"><Money v={x.avgSell} sym={sym} /></td><td className="text-right"><Money v={x.avgProfit} sym={sym} /></td>
            <td className="text-right">{x.avgDays ?? "—"}</td>
          </tr>
        ))}
      </tbody>
    </Grid>
  );
}

async function MarginView({ session, from, to }: { session: Session; from: string; to: string }) {
  const sym = session.business!.currencySymbol;
  if (!can(session, "used_devices.view_buy_price")) return <EmptyState title="Needs permission to see buy prices" hint="used_devices.view_buy_price" />;
  const r = await marginSchemeSales(await getDb(), session, from, to);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[13px] text-ink-soft">Second-hand devices sold under the GST margin scheme (CGST rule 32(5)): tax is charged only on the margin (sale − price paid to the seller); no tax when it is negative. Credit notes are negative. Confirm the treatment with your CA.</p>
      {r.totals && (
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
          <Stat label="Sale value" value={fmt(r.totals.saleValue, sym)} /><Stat label="Purchase value" value={fmt(r.totals.purchaseValue, sym)} />
          <Stat label="Margin" value={fmt(r.totals.margin, sym)} /><Stat label="Taxable value" value={fmt(r.totals.taxable, sym)} tone="blue" /><Stat label="Tax on margin" value={fmt(r.totals.tax, sym)} tone="blue" />
        </div>
      )}
      {r.rows.length === 0 ? <EmptyState title="No margin-scheme sales in these dates" /> : (
        <Grid>
          <thead><tr><th>Date</th><th>Bill</th><th>Customer</th><th>Phone</th><th className="text-right">Sale value</th><th className="text-right">Purchase value</th><th className="text-right">Margin</th><th className="text-right">Taxable</th><th className="text-right">Tax</th></tr></thead>
          <tbody>
            {r.rows.map((x, i) => (
              <tr key={`${x.docId}-${i}`}>
                <td>{fmtDate(x.date)}</td>
                <td><Link href={`/sales/${x.docId}`} className="text-accent hover:underline">{x.docNo ?? `#${x.docId}`}</Link>{x.docType === "sale_return" && <span className="ml-1 text-[12px] text-ink-soft">credit note</span>}</td>
                <td>{x.customer ?? "—"}</td>
                <td>{x.model ?? "—"}<div className="font-mono text-[12px] text-ink-soft">{x.imei}</div></td>
                <td className="text-right">{fmt(x.saleValue, sym)}</td><td className="text-right">{fmt(x.purchaseValue, sym)}</td><td className="text-right">{fmt(x.margin, sym)}</td>
                <td className="text-right">{fmt(x.taxable, sym)}</td><td className="text-right">{fmt(x.tax, sym)}</td>
              </tr>
            ))}
          </tbody>
        </Grid>
      )}
    </div>
  );
}
