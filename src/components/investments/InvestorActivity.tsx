import Link from "next/link";
import { can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getInvestor } from "@/lib/services/investors";
import { dealMoney, investorDeals, settleView } from "@/lib/services/investment-deals";
import { paymentSheetOptions } from "@/lib/services/purchase-options";
import { Badge, Card } from "@/components/ui";
import { SettleDealButton } from "@/components/investments/PayWithInvestors";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";

type Inv = NonNullable<Awaited<ReturnType<typeof getInvestor>>>;

/**
 * One investor's investment side: their deals (with Settle while open) and the investment history — locked, invested,
 * came back, profit, paid out. Shown on the investor page and on the contact page's Investment tab; nothing of the
 * wallet's own history (that is the contact's Wallet tab). Each part follows its own key (§Permissions).
 */
export async function InvestorActivity({ session, inv }: { session: Session; inv: Inv }) {
  const db = await getDb();
  const sym = session.business!.currencySymbol;
  const seeDeals = can(session, "investments.deals.view"), seeProfit = can(session, "investments.profit.view");
  const deals = seeDeals ? await investorDeals(db, session, inv.id) : [];
  const profitOf = new Map(seeProfit ? await Promise.all(deals.filter((d) => d.status !== "cancelled").map(async (d) => [d.id, (await dealMoney(db, session, d.id))?.stakes.find((x) => x.investorId === inv.id)?.profit ?? "0"] as const)) : []);
  const entries = seeProfit ? inv.entries : inv.entries.filter((e) => e.kind !== "profit");
  const canSettle = can(session, "investments.settle") && seeProfit;
  const settle = new Map(canSettle ? await Promise.all(deals.filter((d) => d.status === "open").map(async (d) => [d.id, await settleView(db, session, d.id)] as const)) : []);
  const o = settle.size ? await paymentSheetOptions(session) : { methods: [], accounts: [] };
  return (<>
    {seeDeals && <Card>
      <h2>Deals</h2>
      {deals.length ? (
        <table className="dt">
          <thead><tr><th>Deal</th><th>Purchase</th><th className="num">Their money</th><th className="num">Stake</th><th className="num">Profit %</th>{seeProfit && <th className="num">Their profit</th>}<th>Status</th></tr></thead>
          <tbody>{deals.map((d) => { const st = d.stakes.find((x) => x.investorId === inv.id)!; return (
            <tr key={d.id}>
              <td className="font-mono">{d.dealNo}<div className="font-sans text-[11px] text-ink-soft">{fmtDateTime(d.createdAt)}</div></td>
              <td>{can(session, "purchase.view_all") || can(session, "purchase.view_own") ? <Link href={`/purchases/${d.purchaseId}`} className="text-brand hover:underline">{d.purchaseNo ?? `#${d.purchaseId}`}</Link> : (d.purchaseNo ?? `#${d.purchaseId}`)}<div className="text-[11px] text-ink-soft">of {fmt(d.purchaseTotal, sym)}</div></td>
              <td className="num">{fmt(st.amount, sym)}</td>
              <td className="num text-ink-soft">{st.stakePct}%</td>
              <td className="num">{st.sharePct}%</td>
              {seeProfit && <td className="num font-semibold text-accent-2">{profitOf.has(d.id) ? fmt(profitOf.get(d.id)!, sym) : "—"}{d.status === "open" && <div className="text-[10.5px] font-normal text-ink-soft">so far</div>}</td>}
              <td>{d.status === "open" ? <Badge tone="blue">in stock</Badge> : d.status === "settled" ? <Badge tone="green">settled</Badge> : <Badge>undone</Badge>}
                {settle.get(d.id) && <div className="mt-1"><SettleDealButton small id={d.id} dealNo={d.dealNo} sym={sym} {...settle.get(d.id)!} methods={o.methods} accounts={o.accounts} canPay={can(session, "payment.refund")} /></div>}</td>
            </tr>); })}</tbody>
        </table>
      ) : <p className="text-[12.5px] text-ink-soft">Not in any purchase yet. On a purchase, use Pay with investors.</p>}
    </Card>}
    <Card>
      <h2>Investment history</h2>
      {entries.length ? (
        <table className="dt">
          <thead><tr><th>When</th><th>What</th><th className="num">Amount</th><th className="num">Locked after</th><th>Note</th></tr></thead>
          <tbody>{entries.map((e) => (
            <tr key={e.id}>
              <td className="whitespace-nowrap tabular-nums">{fmtDateTime(e.at)}{e.by && <div className="text-[11px] text-ink-soft">{e.by}</div>}</td>
              <td>{e.kind === "lock" ? <Badge tone="blue">Locked</Badge> : e.kind === "unlock" ? <Badge>Unlocked</Badge> : e.kind === "invest" ? <Badge tone="amber">Invested</Badge> : e.kind === "profit" ? <Badge tone="green">Profit</Badge> : e.kind === "payout" ? <Badge tone="red">Paid out</Badge> : <Badge tone="green">Came back</Badge>}</td>
              <td className="num">{fmt(e.amount, sym)}</td>
              <td className="num text-ink-soft">{fmt(e.lockedAfter, sym)}</td>
              <td className="text-[12.5px] text-ink-soft">{e.note ?? ""}</td>
            </tr>))}</tbody>
        </table>
      ) : <p className="text-[12.5px] text-ink-soft">Nothing locked yet.</p>}
    </Card>
  </>);
}
