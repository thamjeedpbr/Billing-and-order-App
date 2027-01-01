import Link from "next/link";
import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { dealFigures, investorFigures, portalSummary } from "@/lib/services/investment-reports";
import { settleView } from "@/lib/services/investment-deals";
import { paymentSheetOptions } from "@/lib/services/purchase-options";
import { SettleDealButton } from "@/components/investments/PayWithInvestors";
import { Badge, Card, LinkButton, PageHeader, Stat, STAT_STRIP, StatsSkeleton, TableSkeleton } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";

/**
 * modules/investments.md Phase 4 — the investments dashboard: the money investors keep with us (free, locked, in
 * deals), the stock their money bought that is not sold yet, the profit to date (investors' and the shop's), the open
 * deals and the investors. Each part shows only with its own permission (§Permissions).
 */
export default async function InvestmentsDashboard() {
  const session = await requirePermission("investments.dashboard");
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Investments" desc="Investors' money, the stock it bought, and the profit it earned"
        actions={<>
          {can(session, "investments.view") && <LinkButton href="/investments/investors">Investors</LinkButton>}
          {can(session, "investments.reports") && <LinkButton href="/reports/investments">Reports</LinkButton>}
          {can(session, "investments.statement") && <LinkButton href="/reports/investment-statement">Statement</LinkButton>}
        </>} />
      <Suspense fallback={<><StatsSkeleton n={4} /><TableSkeleton cols={6} /></>}><Body session={session} /></Suspense>
    </div>
  );
}

async function Body({ session }: { session: Session }) {
  const db = await getDb();
  const sym = session.business!.currencySymbol;
  const seeProfit = can(session, "investments.profit.view"), seeDeals = can(session, "investments.deals.view"), seeInvestors = can(session, "investments.view");
  const seePurchase = can(session, "purchase.view_all") || can(session, "purchase.view_own");
  const deals = await dealFigures(db, session);
  const [t, investors] = await Promise.all([portalSummary(db, session, deals), seeInvestors ? investorFigures(db, session, deals) : Promise.resolve([])]);
  const open = deals.filter((d) => d.status === "open");
  const settled = deals.filter((d) => d.status === "settled").slice(0, 20);
  const canSettle = can(session, "investments.settle") && seeProfit;
  const settle = new Map(canSettle ? await Promise.all(open.map(async (d) => [d.id, await settleView(db, session, d.id)] as const)) : []);
  const pay = canSettle && open.length ? await paymentSheetOptions(session) : { methods: [], accounts: [] };
  const canReports = can(session, "investments.reports");
  return (<>
    <div className={`grid grid-cols-2 gap-2 lg:grid-cols-4 ${STAT_STRIP}`}>
      <Stat label="Investors' money with us" value={fmt(t.wallet, sym)} hint={`${t.investors} active investor${t.investors === 1 ? "" : "s"}`} tone="blue" />
      <Stat label="Locked" value={fmt(t.locked, sym)} hint="kept for investments" />
      <Stat label="In deals" value={fmt(t.invested, sym)} hint={`${t.openDeals} open deal${t.openDeals === 1 ? "" : "s"}`} />
      <Stat label="Free" value={fmt(t.free, sym)} hint="they may spend it at the shop" />
      <Stat label="Unsold stock (at cost)" value={fmt(t.unsoldValue, sym)} hint="bought with investors' money" />
      {seeProfit && <>
        <Stat label="Profit to date" value={fmt(t.profit, sym)} hint={`${t.settledDeals} settled · ${t.openDeals} open`} tone="green" />
        <Stat label="Investors' share" value={fmt(t.toInvestors, sym)} hint={`${fmt(t.paidToInvestors, sym)} paid`} />
        <Stat label="Shop's share" value={fmt(t.owner, sym)} hint="profit less the investors' share" tone="green" />
      </>}
    </div>
    <div className="grid gap-3 2xl:grid-cols-[minmax(0,1fr)_500px]">
      {seeDeals && <Card className="min-w-0">
        <h2>Open deals</h2>
        {open.length ? (
          <div className="overflow-x-auto"><table className="dt">
            <thead><tr><th>Deal</th><th>Products</th><th className="num">Investors&apos; money</th><th className="num">Sold</th><th className="num">Unsold (at cost)</th>{seeProfit && <><th className="num">Profit so far</th><th className="num">To investors</th></>}{canSettle && <th />}</tr></thead>
            <tbody>{open.map((d) => (
              <tr key={d.id}>
                <td className="whitespace-nowrap font-mono">{seePurchase ? <Link href={`/purchases/${d.purchaseId}`} className="text-brand hover:underline">{d.dealNo}</Link> : d.dealNo}<div className="font-sans text-[11px] text-ink-soft">{fmtDate(d.createdAt)} · {d.purchaseNo}</div></td>
                <td className="text-[12.5px]">{d.products}<div className="text-[11px] text-ink-soft">{d.stakes.map((x) => x.name).join(", ")}</div></td>
                <td className="num">{fmt(d.investorTotal, sym)}</td>
                <td className="num whitespace-nowrap tabular-nums">{Number(d.unitsSold)} / {Number(d.unitsIn)}{Number(d.unitsLeft) <= 0 && <div><Badge tone="green">all sold</Badge></div>}</td>
                <td className="num">{fmt(d.leftValue, sym)}</td>
                {seeProfit && <><td className={`num ${Number(d.profit) < 0 ? "text-red-700" : ""}`}>{fmt(d.profit, sym)}</td><td className="num font-semibold text-accent-2">{fmt(d.toInvestors, sym)}</td></>}
                {canSettle && <td className="text-right">{settle.get(d.id) && <SettleDealButton small id={d.id} dealNo={d.dealNo} sym={sym} {...settle.get(d.id)!} methods={pay.methods} accounts={pay.accounts} canPay={can(session, "payment.refund")} />}</td>}
              </tr>))}</tbody>
          </table></div>
        ) : <p className="text-[12.5px] text-ink-soft">No open deals. On a purchase, use Pay with investors.</p>}
        {settled.length > 0 && <>
          <h2 className="mt-4 flex items-baseline gap-2">Settled deals{canReports && <Link href="/reports/investments" className="text-[12px] font-normal text-brand hover:underline">all deals</Link>}</h2>
          <div className="overflow-x-auto"><table className="dt">
            <thead><tr><th>Deal</th><th>Products</th><th className="num">Investors&apos; money</th><th className="num">Sold</th>{seeProfit && <><th className="num">Profit</th><th className="num">To investors</th></>}</tr></thead>
            <tbody>{settled.map((d) => (
              <tr key={d.id}>
                <td className="whitespace-nowrap font-mono">{seePurchase ? <Link href={`/purchases/${d.purchaseId}`} className="text-brand hover:underline">{d.dealNo}</Link> : d.dealNo}<div className="font-sans text-[11px] text-ink-soft">{fmtDate(d.createdAt)} · {d.purchaseNo}</div></td>
                <td className="text-[12.5px]">{d.products}<div className="text-[11px] text-ink-soft">{d.stakes.map((x) => x.name).join(", ")}</div></td>
                <td className="num">{fmt(d.investorTotal, sym)}</td>
                <td className="num whitespace-nowrap tabular-nums">{Number(d.unitsSold)} / {Number(d.unitsIn)}{Number(d.unitsSold) < Number(d.unitsIn) && <div className="text-[11px] text-ink-soft">rest is the shop&apos;s</div>}</td>
                {seeProfit && <><td className={`num ${Number(d.profit) < 0 ? "text-red-700" : ""}`}>{fmt(d.profit, sym)}</td><td className="num font-semibold text-accent-2">{fmt(d.toInvestors, sym)}</td></>}
              </tr>))}</tbody>
          </table></div>
        </>}
      </Card>}
      {seeInvestors && <Card className="min-w-0">
        <h2>Investors</h2>
        {investors.length ? (
          <div className="overflow-x-auto"><table className="dt">
            <thead><tr><th>Investor</th><th className="num">With us</th><th className="num">In deals</th>{seeProfit && <th className="num">Profit</th>}</tr></thead>
            <tbody>{investors.filter((x) => x.status === "active").slice(0, 12).map((x) => (
              <tr key={x.id}>
                <td><Link href={`/investments/investors/${x.id}`} className="text-brand hover:underline">{x.name}</Link><div className="text-[11px] text-ink-soft"><span className="whitespace-nowrap">{fmt(x.locked, sym)} locked</span> · <span className="whitespace-nowrap">{fmt(x.free, sym)} free</span></div></td>
                <td className="num">{fmt(x.wallet, sym)}</td>
                <td className="num">{fmt(x.invested, sym)}</td>
                {seeProfit && <td className="num text-accent-2">{fmt((Number(x.profitPaid) + Number(x.profitSoFar)).toFixed(2), sym)}</td>}
              </tr>))}</tbody>
          </table></div>
        ) : <p className="text-[12.5px] text-ink-soft">No investors yet.</p>}
      </Card>}
    </div>
  </>);
}
