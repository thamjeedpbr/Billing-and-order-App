import { Suspense } from "react";
import Link from "next/link";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { Badge, Button, EmptyState, Input, LinkButton, LinkTabs, PageHeader, Stat, TableSkeleton, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { linker, str } from "@/lib/list-params";
import { registerRange } from "@/components/used-devices/range";
import { STATUS_PILL } from "@/components/used-devices/status";
import { boughtSold, byBrand, marginSchemeSales, profitPerDevice, usedStock } from "@/lib/services/used-devices-reports";

/**
 * Used-device reports (modules/used-devices.md §Reports): used stock and its age, profit per device, bought / sold by
 * period, by brand / model, margin-scheme sales for GST. URL: view · from · to (the shop's local days).
 */
const VIEWS = { stock: "Used stock", profit: "Profit per device", period: "Bought / sold", brand: "By brand / model", margin: "Margin-scheme sales" } as const;
type View = keyof typeof VIEWS;

export default async function UsedDeviceReportsPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("used_devices.report");
  const sp = await searchParams;
  const { from, to } = registerRange(sp, session.business!.timeZone);
  const raw = str(sp, "view", "stock");
  const view: View = raw in VIEWS ? (raw as View) : "stock";
  const link = linker("/used-devices/reports", { view, from, to }, { view: "stock" });
  return (
    <div>
      <PageHeader title="Used phone reports" subtitle="Stock and its age, profit per phone, buying and selling, brands, margin-scheme GST"
        actions={<>
          {can(session, "used_devices.kyc_register") && <LinkButton href={`/used-devices/register?from=${from}&to=${to}`}>Buy register (KYC)</LinkButton>}
          <LinkButton href="/used-devices">Used phones</LinkButton>
        </>} />
      <Toolbar>
        {view !== "stock" && (
          <form className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="view" value={view} />
            <Input type="date" name="from" defaultValue={from} aria-label="From date" className="!w-40" />
            <span className="text-[13px] text-ink-soft">to</span>
            <Input type="date" name="to" defaultValue={to} aria-label="To date" className="!w-40" />
            <Button type="submit" variant="secondary">Show</Button>
          </form>
        )}
        <LinkTabs label="Report" value={view} href={(v) => link({ view: v })} tabs={(Object.keys(VIEWS) as View[]).map((v) => ({ value: v, label: VIEWS[v] }))} />
      </Toolbar>
      <Suspense key={`${view}:${from}:${to}`} fallback={<TableSkeleton cols={8} />}>
        {view === "stock" && <StockView session={session} />}
        {view === "profit" && <ProfitView session={session} from={from} to={to} />}
        {view === "period" && <PeriodView session={session} from={from} to={to} />}
        {view === "brand" && <BrandView session={session} from={from} to={to} />}
        {view === "margin" && <MarginView session={session} from={from} to={to} />}
      </Suspense>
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
      {r.rows.length === 0 ? <EmptyState title="No used phones in stock" /> : (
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
      {r.rows.length === 0 ? <EmptyState title="No used phones sold in these dates" /> : (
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
  if (!rows.length) return <EmptyState title="No used phones in these dates" />;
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
      <p className="text-[13px] text-ink-soft">Second-hand phones sold under the GST margin scheme (CGST rule 32(5)): tax is charged only on the margin (sale − price paid to the seller); no tax when it is negative. Credit notes are negative. Confirm the treatment with your CA.</p>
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
