import Link from "next/link";
import type { ReactNode } from "react";
import type { Session } from "@/lib/auth/session";
import { Badge, Card, Stat } from "@/components/ui";
import { money, qty, fmtDate, fmtDateShort, fmtDateTime } from "@/lib/format";
import type { ReportFilters } from "@/lib/reports/types";
import { RANGE_LABELS } from "@/lib/reports/range";
import { dashKpis, revenueSeries, creditSummary, pendingDues, stockAlerts, recentDocs, topLists, systemStatus, type DashAccess } from "@/lib/services/dashboard";
import { RevenueChart } from "./RevenueChart";

/**
 * Dashboard widgets (modules/dashboard.md). Each is an async server component that runs its own query, so the page
 * streams every card through its own <Suspense> boundary and a slow widget never holds up the others.
 */

const symOf = (s: Session) => s.business!.currencySymbol;
/** Carry the dashboard's location into a report link so the numbers match what the user drills into. */
const reportHref = (slug: string, f: ReportFilters, extra = "") => `/reports/${slug}?${f.locationId ? `locationId=${f.locationId}&` : ""}${extra}`.replace(/[?&]$/, "");
const rangeLabel = (f: ReportFilters) => (f.range === "custom" ? `${fmtDateShort(f.from)} – ${fmtDateShort(f.to)}` : RANGE_LABELS[f.range]);

function Widget({ title, action, children, className }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card className={className}>
      <div className="gbox-title flex items-center justify-between gap-2"><span>{title}</span>{action}</div>
      {children}
    </Card>
  );
}
const More = ({ href, children = "View report" }: { href: string; children?: ReactNode }) => <Link href={href} className="text-[13px] font-semibold normal-case tracking-normal text-accent hover:underline">{children}</Link>;
const Empty = ({ children }: { children: ReactNode }) => <p className="py-6 text-center text-[13.5px] text-ink-soft">{children}</p>;

function change(now: string | null, before: string | null) {
  const a = Number(now ?? 0), b = Number(before ?? 0);
  if (!b) return null;
  const pct = ((a - b) / Math.abs(b)) * 100;
  return `${pct >= 0 ? "▲" : "▼"} ${Math.abs(pct).toFixed(0)}%`;
}

// ---------------------------------------------------------------- KPI tiles
export async function KpiTiles({ session, f, access }: { session: Session; f: ReportFilters; access: DashAccess }) {
  const t = access.tiles, sym = symOf(session);
  const k = await dashKpis(session, f, t);
  const today = change(k.today, k.yesterday), month = change(k.month, k.prevMonth);
  const tiles: ReactNode[] = [];
  if (t.sales) {
    tiles.push(<Stat slim key="today" label="Sales today" value={money(k.today, sym)} tone="green" href={reportHref("daily-sales", f, "range=today")}
      hint={`${k.todayCount ?? 0} bills${today ? ` · ${today} vs yesterday` : ` · yesterday ${money(k.yesterday, sym)}`}`} />);
    tiles.push(<Stat slim key="month" label="Sales this month" value={money(k.month, sym)} tone="green" href={reportHref("daily-sales", f, "range=this_month")}
      hint={month ? `${month} vs same days last month` : `Last month to date ${money(k.prevMonth, sym)}`} />);
  }
  if (t.profit) tiles.push(<Stat slim key="profit" label="Gross profit (month)" value={money(k.profit, sym)} tone={Number(k.profit) >= 0 ? "green" : "red"} href={reportHref("profit-by-day", f, "range=this_month")} hint="Net sales − cost of goods" />);
  if (t.purchases) tiles.push(<Stat slim key="purchases" label="Purchases (month)" value={money(k.purchases, sym)} tone="blue" href={reportHref("purchases", f, "range=this_month")} hint="Received bills" />);
  if (t.expenses) tiles.push(<Stat slim key="expenses" label="Expenses (month)" value={money(k.expenses, sym)} tone="amber" href={reportHref("expenses", f, "range=this_month")} />);
  if (t.receivable) tiles.push(<Stat slim key="recv" label="To collect" value={money(k.receivable, sym)} tone={Number(k.receivable) > 0.005 ? "red" : "neutral"} href={reportHref("receivables-ageing", f)} hint="Open customer invoices" />);
  if (t.payable) tiles.push(<Stat slim key="pay" label="To pay" value={money(k.payable, sym)} tone={Number(k.payable) > 0.005 ? "amber" : "neutral"} href={reportHref("payables-ageing", f)} hint="Open supplier bills" />);
  if (t.stockValue) tiles.push(<Stat slim key="stock" label="Stock value" value={money(k.stockValue, sym)} tone="blue" href={reportHref("stock-value", f)} hint="At FIFO cost" />);
  if (!tiles.length) return null;
  return <div className="mb-3 grid grid-cols-2 gap-2 lg:grid-cols-4">{tiles}</div>;
}

// ---------------------------------------------------------------- revenue
export async function RevenueWidget({ session, f }: { session: Session; f: ReportFilters }) {
  const r = await revenueSeries(session, f);
  const total = r.points.reduce((a, p) => a + p.net, 0), bills = r.points.reduce((a, p) => a + p.invoices, 0);
  return (
    <Widget title={`Sales · ${rangeLabel(f)}`} action={<More href={reportHref("daily-sales", f, f.range === "custom" ? `from=${f.from}&to=${f.to}` : `range=${f.range}`)} />}>
      <div className="mb-2 flex items-baseline gap-3">
        <span className="text-[22px] font-semibold tabular-nums">{money(total, symOf(session))}</span>
        <span className="text-[13px] text-ink-soft">{bills} bills{bills ? ` · avg ${money(total / bills, symOf(session))}` : ""}</span>
      </div>
      {bills === 0 && total === 0 ? <Empty>No sales in this period.</Empty> : <RevenueChart points={r.points} unit={r.unit} sym={symOf(session)} />}
    </Widget>
  );
}

// ---------------------------------------------------------------- credit analysis
export async function CreditWidget({ session, f }: { session: Session; f: ReportFilters }) {
  const c = await creditSummary(session, f), sym = symOf(session);
  const tone = ["bg-[#CFE0FA]", "bg-[#9DBCF5]", "bg-[#5B8DEF]", "bg-[#1A5FE0]", "bg-[#0B3D91]"];
  return (
    <Widget title="Money to collect" action={<More href={reportHref("receivables-ageing", f)} />}>
      {c.total <= 0.005 ? <Empty>Nothing outstanding — every invoice is paid.</Empty> : (<>
        <div className="mb-2 flex items-baseline gap-2"><span className="text-[22px] font-semibold tabular-nums text-accent">{money(c.total, sym)}</span><span className="text-[13px] text-ink-soft">from {c.customers} customer{c.customers === 1 ? "" : "s"}</span></div>
        <div className="mb-2 flex h-2.5 gap-[2px] overflow-hidden rounded-full" aria-hidden>
          {c.buckets.filter((b) => b.amount > 0).map((b) => <div key={b.key} className={tone[c.buckets.indexOf(b)]} style={{ width: `${(b.amount / c.total) * 100}%` }} />)}
        </div>
        <ul className="mb-3 grid grid-cols-1 gap-y-0.5 text-[12px]">
          {c.buckets.map((b, i) => (
            <li key={b.key} className="flex items-center gap-2"><span className={`h-2 w-2 rounded-sm ${tone[i]}`} /><span className="text-ink-soft">{b.label}</span><span className="ml-auto tabular-nums">{money(b.amount, sym)}</span></li>
          ))}
        </ul>
        <div className="border-t border-line-soft pt-2 text-[13px] font-semibold text-ink-soft">Top customers</div>
        <ul className="mt-1 text-[13.5px]">
          {c.top.map((t) => (
            <li key={t.id} className="flex items-center gap-2 py-0.5"><Link href={`/contacts/${t.id}`} className="truncate hover:text-brand-2 hover:underline">{t.name}</Link><span className="shrink-0 text-[11px] text-ink-soft">since {fmtDateShort(t.oldest)}</span><span className="ml-auto shrink-0 font-semibold tabular-nums">{money(t.total, sym)}</span></li>
          ))}
        </ul>
      </>)}
    </Widget>
  );
}

// ---------------------------------------------------------------- pending payments
function DueList({ title, docs, sym, empty }: { title: string; docs: Awaited<ReturnType<typeof pendingDues>>["customers"]; sym: string; empty: string }) {
  if (!docs) return null;
  return (
    <div>
      <div className="mb-1 text-[13px] font-semibold text-ink-soft">{title}</div>
      {!docs.length ? <p className="py-3 text-[13.5px] text-ink-soft">{empty}</p> : (
        <ul className="text-[13.5px]">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center gap-2 border-b border-line-soft py-1.5 last:border-0">
              <Link href={d.href} className="hidden shrink-0 whitespace-nowrap text-[13px] font-semibold text-accent hover:underline sm:inline">{d.docNo}</Link>
              <span className="min-w-0 truncate">{d.contactId ? <Link href={`/contacts/${d.contactId}`} className="hover:underline">{d.contact}</Link> : d.contact}</span>
              <span className="ml-auto shrink-0">{d.daysOver > 0 ? <Badge tone="red">{d.daysOver}d overdue</Badge> : d.daysOver === 0 ? <Badge tone="amber">due today</Badge> : <span className="text-[12.5px] text-ink-soft">due {fmtDate(d.dueOn)}</span>}</span>
              <span className="shrink-0 text-right font-semibold tabular-nums sm:w-24">{money(d.due, sym)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
export async function DuesWidget({ session, f, access }: { session: Session; f: ReportFilters; access: DashAccess }) {
  const d = await pendingDues(session, f, access.tiles), sym = symOf(session);
  const overdue = [d.customers && `${money(d.overdueIn, sym)} overdue from customers`, d.suppliers && `${money(d.overdueOut, sym)} overdue to suppliers`].filter(Boolean).join(" · ");
  return (
    <Widget title="Pending payments" action={access.tiles.receivable ? <More href="/contacts/customers">Customers</More> : undefined}>
      <p className="mb-2 text-[13px] text-ink-soft">{overdue}. Oldest first.</p>
      <div className="grid gap-4">
        <DueList title="Customers owe" docs={d.customers} sym={sym} empty="No open customer invoices." />
        <DueList title="We owe suppliers" docs={d.suppliers} sym={sym} empty="No open supplier bills." />
      </div>
    </Widget>
  );
}

// ---------------------------------------------------------------- stock alerts
export async function StockWidget({ session, f }: { session: Session; f: ReportFilters }) {
  const s = await stockAlerts(session, f);
  return (
    <Widget title="Stock alerts" action={<More href={reportHref("low-stock", f)}>Low stock</More>}>
      <div className="mb-3 grid grid-cols-3 gap-2 text-center">
        <Link href={reportHref("low-stock", f)} className="rounded-md border border-line px-2 py-1.5 hover:border-brand-2"><div className={`text-[18px] font-bold tabular-nums ${s.lowCount ? "text-accent-2" : ""}`}>{s.lowCount}</div><div className="text-[11px] text-ink-soft">Low</div></Link>
        <Link href={reportHref("low-stock", f)} className="rounded-md border border-line px-2 py-1.5 hover:border-brand-2"><div className={`text-[18px] font-bold tabular-nums ${s.outCount ? "text-red-700" : ""}`}>{s.outCount}</div><div className="text-[11px] text-ink-soft">Out of stock</div></Link>
        <Link href={reportHref("stock-expiry", f)} className="rounded-md border border-line px-2 py-1.5 hover:border-brand-2"><div className={`text-[18px] font-bold tabular-nums ${s.expiredCount ? "text-red-700" : s.expiringCount ? "text-accent-2" : ""}`}>{s.expiringCount}</div><div className="text-[11px] text-ink-soft">Expiring ≤ 30d</div></Link>
      </div>
      {!s.low.length && !s.expiring.length ? <Empty>All stock is above its reorder level and nothing is expiring.</Empty> : (
        <ul className="text-[13.5px]">
          {s.low.map((r) => (
            <li key={`l${r.productId}-${r.location}`} className="flex items-center gap-2 border-b border-line-soft py-1.5 last:border-0">
              <Link href={`/products/${r.productId}`} className="min-w-0 truncate hover:text-brand-2 hover:underline">{r.product}</Link>
              <span className="shrink-0 text-[11px] text-ink-soft">{r.location}</span>
              <span className="ml-auto shrink-0">{r.qty <= 0 ? <Badge tone="red">Out</Badge> : <Badge tone="amber">Low</Badge>}</span>
              <span className="w-24 shrink-0 text-right tabular-nums"><b>{qty(r.qty)}</b><span className="text-ink-soft"> / {qty(r.threshold)}</span></span>
            </li>
          ))}
          {s.expiring.map((r, i) => (
            <li key={`e${i}`} className="flex items-center gap-2 border-b border-line-soft py-1.5 last:border-0">
              <Link href={`/products/${r.productId}`} className="min-w-0 truncate hover:text-brand-2 hover:underline">{r.product}</Link>
              <span className="shrink-0 font-mono text-[11px] text-ink-soft">{r.lot ?? r.location}</span>
              <span className="ml-auto shrink-0">{r.daysLeft < 0 ? <Badge tone="red">Expired</Badge> : <Badge tone="amber">{r.daysLeft}d left</Badge>}</span>
              <span className="w-24 shrink-0 text-right tabular-nums">{qty(r.qty)}</span>
            </li>
          ))}
        </ul>
      )}
    </Widget>
  );
}

// ---------------------------------------------------------------- recent activity
const KIND = { sale: { label: "Sale", tone: "green" }, purchase: { label: "Purchase", tone: "blue" }, expense: { label: "Expense", tone: "amber" } } as const;
const PAY_TONE: Record<string, "green" | "amber" | "red"> = { paid: "green", partial: "amber", due: "red" };
const PAY_WORD: Record<string, string> = { paid: "Paid", partial: "Part paid", due: "Not paid" };
export async function RecentWidget({ session, f }: { session: Session; f: ReportFilters }) {
  const rows = await recentDocs(session, f), sym = symOf(session);
  return (
    <Widget title="Recent activity">
      {!rows.length ? <Empty>No sales, purchases or expenses yet.</Empty> : (
        <ul className="text-[13.5px]">
          {rows.map((r) => (
            <li key={`${r.kind}${r.id}`} className="flex items-center gap-2 border-b border-line-soft py-1.5 last:border-0">
              <Badge tone={KIND[r.kind].tone}>{KIND[r.kind].label}</Badge>
              <Link href={r.href} className="shrink-0 whitespace-nowrap font-mono text-[12px] text-brand-2 hover:underline">{r.docNo}</Link>
              <span className="hidden min-w-0 truncate text-ink-soft sm:inline">{r.contact ?? ""}</span>
              <span className="ml-auto hidden shrink-0 text-[11px] text-ink-soft sm:inline">{fmtDateTime(r.at)}</span>
              {r.status === "cancelled" ? <Badge tone="red">Cancelled</Badge> : r.paymentStatus && PAY_TONE[r.paymentStatus] ? <Badge tone={PAY_TONE[r.paymentStatus]}>{PAY_WORD[r.paymentStatus]}</Badge> : null}
              <span className="ml-auto shrink-0 text-right font-semibold tabular-nums sm:ml-0 sm:w-24">{money(r.total, sym)}</span>
            </li>
          ))}
        </ul>
      )}
    </Widget>
  );
}

// ---------------------------------------------------------------- top products / customers
export async function TopWidget({ session, f }: { session: Session; f: ReportFilters }) {
  const t = await topLists(session, f), sym = symOf(session);
  const maxP = Math.max(1, ...t.products.map((p) => p.total));
  return (
    <Widget title={`Top sellers · ${rangeLabel(f)}`} action={<More href={reportHref("trending-products", f, `by=value${f.range === "custom" ? `&from=${f.from}&to=${f.to}` : `&range=${f.range}`}`)} />}>
      {!t.products.length ? <Empty>No sales in this period.</Empty> : (<>
        <ul className="mb-3 text-[13.5px]">
          {t.products.map((p) => (
            <li key={p.id} className="py-1">
              <div className="flex items-center gap-2"><Link href={`/products/${p.id}`} className="min-w-0 truncate hover:text-brand-2 hover:underline">{p.name}</Link><span className="shrink-0 text-[11px] text-ink-soft">× {qty(p.qty)}</span><span className="ml-auto shrink-0 font-semibold tabular-nums">{money(p.total, sym)}</span></div>
              <div className="mt-0.5 h-1.5 rounded-full bg-line-soft"><div className="h-1.5 rounded-full bg-brand" style={{ width: `${(p.total / maxP) * 100}%` }} /></div>
            </li>
          ))}
        </ul>
        {t.customers.length > 0 && (<>
          <div className="border-t border-line-soft pt-2 text-[13px] font-semibold text-ink-soft">Top customers</div>
          <ul className="mt-1 text-[13.5px]">
            {t.customers.map((c) => (
              <li key={c.id} className="flex items-center gap-2 py-0.5"><Link href={`/contacts/${c.id}`} className="min-w-0 truncate hover:text-brand-2 hover:underline">{c.name}</Link><span className="shrink-0 text-[11px] text-ink-soft">{c.invoices} bills</span><span className="ml-auto shrink-0 font-semibold tabular-nums">{money(c.total, sym)}</span></li>
            ))}
          </ul>
        </>)}
      </>)}
    </Widget>
  );
}

// ---------------------------------------------------------------- system
export async function SystemWidget({ session, f }: { session: Session; f: ReportFilters }) {
  const s = await systemStatus(session, f), sym = symOf(session);
  return (
    <Widget title="System & registers">
      {s.jobs && (
        <div className="mb-3">
          <div className="flex flex-wrap gap-1.5">
            {s.jobs.failed ? <Badge tone="red">{s.jobs.failed} failed job{s.jobs.failed === 1 ? "" : "s"} (7 days)</Badge> : <Badge tone="green">No failed jobs</Badge>}
            {s.jobs.stuck > 0 && <Badge tone="red">{s.jobs.stuck} stuck</Badge>}
            {s.jobs.queued > 0 && <Badge tone="amber">{s.jobs.queued} waiting &gt; 10 min</Badge>}
          </div>
          {s.jobs.lastErrors.length > 0 && (
            <ul className="mt-2 text-[12px]">
              {s.jobs.lastErrors.map((e) => <li key={e.id} className="truncate py-0.5" title={e.error ?? ""}><span className="font-mono text-[12.5px]">{e.kind}</span> <span className="text-ink-soft">· {fmtDateTime(e.at)} · {e.error ?? "no message"}</span></li>)}
            </ul>
          )}
        </div>
      )}
      {s.registers && (<>
        <div className="mb-1 text-[13px] font-semibold text-ink-soft">Open registers</div>
        {!s.registers.length ? <p className="py-1 text-[13.5px] text-ink-soft">No register is open.</p> : (
          <ul className="text-[13.5px]">
            {s.registers.map((r) => <li key={r.id} className="flex items-center gap-2 py-0.5"><span className="truncate">{r.user}</span><span className="shrink-0 text-[11px] text-ink-soft">{r.location} · since {fmtDateTime(r.openedAt)}</span><span className="ml-auto shrink-0 tabular-nums text-ink-soft">float {money(r.opening, sym)}</span></li>)}
          </ul>
        )}
        <div className="mt-2"><More href={reportHref("registers", f)}>Register report</More></div>
      </>)}
    </Widget>
  );
}

/** Card-sized skeleton for a streaming widget. */
export function WidgetSkeleton({ h = 260 }: { h?: number }) {
  return <div className="animate-pulse rounded-md border border-line bg-white" style={{ height: h }} />;
}
