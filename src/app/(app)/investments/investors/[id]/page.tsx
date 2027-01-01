import { payingBranch } from "@/lib/auth/locations";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission, can, canPayDues } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getInvestor } from "@/lib/services/investors";
import { InvestorActivity } from "@/components/investments/InvestorActivity";
import { paymentSheetOptions } from "@/lib/services/purchase-options";
import { Badge, Card, RecordHeader } from "@/components/ui";
import { WalletButtons } from "@/components/contacts/WalletPanel";
import { EditInvestorButton, LockButtons } from "@/components/investments/InvestorForms";
import { ShareStatementButton } from "@/components/investments/ShareStatement";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";

/**
 * modules/investments.md — one investor: only their investment side — money with us (Add funds locks it, Pay out
 * from what is free), Lock / Unlock, their deals with Settle, the investment history and the profile. The wallet's
 * own history stays on the contact page.
 */
export default async function InvestorPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("investments.view");
  const { id } = await params;
  const db = await getDb();
  const inv = await getInvestor(db, session, Number(id));
  if (!inv) notFound();
  const seeContact = can(session, "contact.customer.view_all") || can(session, "contact.customer.view_own");
  const sym = session.business!.currencySymbol;
  const o = await paymentSheetOptions(session, payingBranch(session));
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
          <InvestorActivity session={session} inv={inv} />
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
            {seeWallet && <div className="mt-2"><WalletButtons side="customer" contactId={inv.contactId} name={inv.name} balance={Number(inv.wallet)} locked={Number(inv.locked) + Number(inv.invested)}
              methods={o.methods} accounts={o.accounts} sym={sym} canTopUp={canPayDues(session, "in")} canWithdraw={can(session, "payment.refund")} lockFor={can(session, "investments.lock") ? inv.id : undefined} /></div>}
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
