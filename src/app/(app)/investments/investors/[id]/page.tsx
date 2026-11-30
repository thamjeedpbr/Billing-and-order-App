import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission, can, canPayDues } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getInvestor } from "@/lib/services/investors";
import { dealMoney, investorDeals } from "@/lib/services/investment-deals";
import { walletHistory } from "@/lib/services/wallet";
import { paymentSheetOptions } from "@/lib/services/purchase-options";
import { Badge, Card, RecordHeader } from "@/components/ui";
import { WalletPanel } from "@/components/contacts/WalletPanel";
import { EditInvestorButton, LockButtons } from "@/components/investments/InvestorForms";
import { ShareStatementButton } from "@/components/investments/ShareStatement";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";

/**
 * modules/investments.md — one investor: their wallet (add funds / withdraw through the wallet panel), the part locked
 * for investments with Lock / Unlock, the profile (default profit share, status) and the lock history.
 */
export default async function InvestorPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("investments.view");
  const { id } = await params;
  const db = await getDb();
  const inv = await getInvestor(db, session, Number(id));
  if (!inv) notFound();
  // §Permissions: deals, profit and the statement each have their own key
  const seeDeals = can(session, "investments.deals.view"), seeProfit = can(session, "investments.profit.view");
  const deals = seeDeals ? await investorDeals(db, session, inv.id) : [];
  const profitOf = new Map(seeProfit ? await Promise.all(deals.filter((d) => d.status !== "cancelled").map(async (d) => [d.id, (await dealMoney(db, session, d.id))?.stakes.find((x) => x.investorId === inv.id)?.profit ?? "0"] as const)) : []);
  const seeContact = can(session, "contact.customer.view_all") || can(session, "contact.customer.view_own");
  const entries = seeProfit ? inv.entries : inv.entries.filter((e) => e.kind !== "profit");
  const sym = session.business!.currencySymbol;
  const o = await paymentSheetOptions(session);
  const seeWallet = can(session, "contact.wallet_view") || can(session, "contact.view_ledger");
  return (
    <div className="flex flex-col gap-3">
      <RecordHeader backHref="/investments/investors" title={inv.name} meta={<span className="tabular-nums">{inv.mobile}</span>}
        pills={<>{inv.status === "paused" ? <Badge tone="amber">paused</Badge> : <Badge tone="green">active</Badge>}<Badge tone="blue">{Number(inv.defaultSharePct)}% profit share</Badge></>}
        actions={<>
          {can(session, "investments.statement") && <Link href={`/reports/investment-statement?investor=${inv.id}`} className="text-[13px] text-brand hover:underline">Investment statement</Link>}
          {can(session, "investments.statement.share") && <ShareStatementButton id={inv.id} name={inv.name} mobile={inv.mobile} token={inv.publicToken} businessName={session.business!.name} />}
          {seeContact && <Link href={`/contacts/${inv.contactId}`} className="text-[13px] text-brand hover:underline">Open contact</Link>}
          {can(session, "investments.manage") && <EditInvestorButton id={inv.id} defaultSharePct={inv.defaultSharePct} status={inv.status} note={inv.note} />}
        </>} />
      <div className="grid gap-3 lg:grid-cols-[1fr_320px]">
        <div className="flex min-w-0 flex-col gap-3">
          {seeWallet && <WalletPanel side="customer" contactId={inv.contactId} name={inv.name} balance={Number(inv.wallet)} locked={Number(inv.locked) + Number(inv.invested)} entries={await walletHistory(session, inv.contactId, "customer")}
            methods={o.methods} accounts={o.accounts} sym={sym} canTopUp={canPayDues(session, "in")} canWithdraw={can(session, "payment.refund")} lockFor={can(session, "investments.lock") ? inv.id : undefined} />}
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
                    <td>{d.status === "open" ? <Badge tone="blue">in stock</Badge> : d.status === "settled" ? <Badge tone="green">settled</Badge> : <Badge>undone</Badge>}</td>
                  </tr>); })}</tbody>
              </table>
            ) : <p className="text-[12.5px] text-ink-soft">Not in any purchase yet. On a purchase, use Pay with investors.</p>}
          </Card>}
          <Card>
            <h2>History</h2>
            {entries.length ? (
              <table className="dt">
                <thead><tr><th>When</th><th>What</th><th className="num">Amount</th><th className="num">Locked after</th><th>Note</th></tr></thead>
                <tbody>{entries.map((e) => (
                  <tr key={e.id}>
                    <td className="whitespace-nowrap tabular-nums">{fmtDateTime(e.at)}{e.by && <div className="text-[11px] text-ink-soft">{e.by}</div>}</td>
                    <td>{e.kind === "lock" ? <Badge tone="blue">Locked</Badge> : e.kind === "unlock" ? <Badge>Unlocked</Badge> : e.kind === "invest" ? <Badge tone="amber">Invested</Badge> : e.kind === "profit" ? <Badge tone="green">Profit</Badge> : <Badge tone="green">Came back</Badge>}</td>
                    <td className="num">{fmt(e.amount, sym)}</td>
                    <td className="num text-ink-soft">{fmt(e.lockedAfter, sym)}</td>
                    <td className="text-[12.5px] text-ink-soft">{e.note ?? ""}</td>
                  </tr>))}</tbody>
              </table>
            ) : <p className="text-[12.5px] text-ink-soft">Nothing locked yet.</p>}
          </Card>
        </div>
        <div className="flex flex-col gap-3">
          <Card>
            <h2>Money</h2>
            <dl className="grid grid-cols-[1fr_auto] gap-y-1.5 text-[13px]">
              <dt className="text-ink-soft">In the wallet</dt><dd className="text-right font-semibold tabular-nums">{fmt(inv.wallet, sym)}</dd>
              <dt className="text-ink-soft">Locked for investments</dt><dd className="text-right font-semibold tabular-nums text-accent-2">{fmt(inv.locked, sym)}</dd>
              <dt className="text-ink-soft">In deals (in stock)</dt><dd className="text-right tabular-nums">{fmt(inv.invested, sym)}</dd>
              <dt className="text-ink-soft">Free to spend</dt><dd className="text-right tabular-nums">{fmt(inv.free, sym)}</dd>
            </dl>
            <p className="mt-2 text-[11.5px] text-ink-soft">Locked money and money in deals can&apos;t pay their own bills or be withdrawn. Free money they may spend at the shop, or leave.</p>
            {(can(session, "investments.lock") || can(session, "investments.unlock")) && <LockButtons id={inv.id} free={inv.free} locked={inv.locked} sym={sym} canLock={can(session, "investments.lock")} canUnlock={can(session, "investments.unlock")} />}
          </Card>
          <Card>
            <h2>Profile</h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
              <dt className="text-ink-soft">Profit share</dt><dd>{Number(inv.defaultSharePct)}% <span className="text-ink-soft">by default, each purchase can change it</span></dd>
              <dt className="text-ink-soft">Status</dt><dd>{inv.status === "paused" ? "Paused" : "Active"}</dd>
              <dt className="text-ink-soft">Investor since</dt><dd>{fmtDateTime(inv.createdAt)}</dd>
              {inv.note && <><dt className="text-ink-soft">Note</dt><dd className="whitespace-pre-wrap">{inv.note}</dd></>}
            </dl>
          </Card>
        </div>
      </div>
    </div>
  );
}
