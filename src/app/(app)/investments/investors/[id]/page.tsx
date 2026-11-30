import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission, can, canPayDues } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getInvestor } from "@/lib/services/investors";
import { walletHistory } from "@/lib/services/wallet";
import { paymentSheetOptions } from "@/lib/services/purchase-options";
import { Badge, Card, RecordHeader } from "@/components/ui";
import { WalletPanel } from "@/components/contacts/WalletPanel";
import { EditInvestorButton, LockButtons } from "@/components/investments/InvestorForms";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";

/**
 * modules/investments.md — one investor: their wallet (add funds / withdraw through the wallet panel), the part locked
 * for investments with Lock / Unlock, the profile (default profit share, status) and the lock history.
 */
export default async function InvestorPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("investments.view");
  const { id } = await params;
  const inv = await getInvestor(await getDb(), session, Number(id));
  if (!inv) notFound();
  const sym = session.business!.currencySymbol;
  const o = await paymentSheetOptions(session);
  const seeWallet = can(session, "contact.wallet_view") || can(session, "contact.view_ledger");
  return (
    <div className="flex flex-col gap-3">
      <RecordHeader backHref="/investments/investors" title={inv.name} meta={<span className="tabular-nums">{inv.mobile}</span>}
        pills={<>{inv.status === "paused" ? <Badge tone="amber">paused</Badge> : <Badge tone="green">active</Badge>}<Badge tone="blue">{Number(inv.defaultSharePct)}% profit share</Badge></>}
        actions={<>
          <Link href={`/contacts/${inv.contactId}`} className="text-[13px] text-brand hover:underline">Open contact</Link>
          {can(session, "investments.manage") && <EditInvestorButton id={inv.id} defaultSharePct={inv.defaultSharePct} status={inv.status} note={inv.note} />}
        </>} />
      <div className="grid gap-3 lg:grid-cols-[1fr_320px]">
        <div className="flex min-w-0 flex-col gap-3">
          {seeWallet && <WalletPanel side="customer" contactId={inv.contactId} name={inv.name} balance={Number(inv.wallet)} locked={Number(inv.locked)} entries={await walletHistory(session, inv.contactId, "customer")}
            methods={o.methods} accounts={o.accounts} sym={sym} canTopUp={canPayDues(session, "in")} canWithdraw={can(session, "payment.refund")} />}
          <Card>
            <h2>Lock history</h2>
            {inv.entries.length ? (
              <table className="dt">
                <thead><tr><th>When</th><th>What</th><th className="num">Amount</th><th className="num">Locked after</th><th>Note</th></tr></thead>
                <tbody>{inv.entries.map((e) => (
                  <tr key={e.id}>
                    <td className="whitespace-nowrap tabular-nums">{fmtDateTime(e.at)}{e.by && <div className="text-[11px] text-ink-soft">{e.by}</div>}</td>
                    <td>{e.kind === "lock" ? <Badge tone="blue">Locked</Badge> : <Badge>Unlocked</Badge>}</td>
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
              <dt className="text-ink-soft">Free to spend</dt><dd className="text-right tabular-nums">{fmt(inv.free, sym)}</dd>
            </dl>
            <p className="mt-2 text-[11.5px] text-ink-soft">Locked money can&apos;t pay their own bills or be withdrawn. Free money they may spend at the shop, or leave.</p>
            {can(session, "investments.lock") && <LockButtons id={inv.id} free={inv.free} locked={inv.locked} sym={sym} />}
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
