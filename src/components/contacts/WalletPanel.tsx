"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button, Card } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { CollectPaymentModal, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { walletTopUp, walletWithdraw } from "@/lib/services/wallet";
import type { WalletEntry } from "@/lib/services/customer-balance";

type Side = "customer" | "supplier";

/**
 * Wallet tab on a customer / supplier: balance, Add funds, Withdraw, and every movement with a running balance.
 * Top-ups and withdrawals are real payments into / out of a payment account (they show on its statement with the note);
 * "Used on …" lines only set earlier money against a bill — no account moves.
 */
export function WalletPanel({ side, contactId, name, balance, entries, methods, accounts, sym, canTopUp, canWithdraw }: {
  side: Side; contactId: number; name: string; balance: number; entries: WalletEntry[]; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[];
  sym: string; canTopUp: boolean; canWithdraw: boolean;
}) {
  const [move, setMove] = useState<"top_up" | "withdraw" | null>(null);
  const sup = side === "supplier";
  const KIND: Record<WalletEntry["kind"], { label: string; tone: "green" | "blue" | "amber" | "red" | "neutral" }> = {
    top_up: { label: sup ? "Paid ahead" : "Added", tone: "green" },
    advance: { label: sup ? "Advance paid" : "Advance", tone: "blue" },
    used: { label: "Used", tone: "amber" },
    withdraw: { label: sup ? "Returned to us" : "Withdrawn", tone: "red" },
    refund: { label: "Refund", tone: "red" },
  };
  const rows = [...entries].reverse(); // newest first
  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="!m-0 !border-0 !bg-transparent !p-0">💳 Wallet</h2>
          <div className={`text-[26px] font-bold tabular-nums ${balance > 0.005 ? "text-emerald-700" : "text-ink-soft"}`}>{fmt(balance, sym)}</div>
          <div className="text-[11.5px] text-ink-soft">{sup ? `money paid to ${name} ahead, not yet used on a purchase` : `money ${name} paid ahead, not yet used on a bill`}</div>
        </div>
        <div className="flex gap-1.5">
          {canTopUp && <Button type="button" variant="money" onClick={() => setMove("top_up")}>{sup ? "+ Pay ahead" : "+ Add funds"}</Button>}
          {canWithdraw && balance > 0.005 && <Button type="button" variant="secondary" onClick={() => setMove("withdraw")}>{sup ? "Take back" : "Withdraw"}</Button>}
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="py-6 text-center text-[12.5px] text-ink-soft">No wallet activity yet.</p>
      ) : (
        <div className="overflow-auto rounded-md border border-line">
          <table className="dt">
            <thead><tr><th>Date</th><th>Type</th><th>Details</th><th className="num">In</th><th className="num">Out</th><th className="num">Balance</th></tr></thead>
            <tbody>
              {rows.map((e, i) => {
                const amt = Number(e.amount); const k = KIND[e.kind];
                const href = e.docId ? (e.docType === "purchase" ? `/purchases/${e.docId}` : `/sales/${e.docId}`) : null;
                return (
                  <tr key={i}>
                    <td className="whitespace-nowrap tabular-nums text-[12px]">{fmtDateTime(e.at)}</td>
                    <td><Badge tone={k.tone}>{k.label}</Badge></td>
                    <td className="text-[12.5px]">
                      {href ? <>On <Link href={href} className="font-mono font-semibold text-brand hover:underline">{e.ref ?? `#${e.docId}`}</Link> <span className="text-ink-soft">— no money moved</span></>
                        : <><span className="font-medium">{[e.method, e.account].filter(Boolean).join(" · ") || "—"}</span>{e.ref && <span className="text-ink-soft"> · ref {e.ref}</span>}
                          {e.note && <div className="text-[11.5px] text-ink-soft">{e.note}</div>}</>}
                    </td>
                    <td className="num font-semibold text-emerald-700">{amt > 0 ? fmt(amt, sym) : ""}</td>
                    <td className="num font-semibold text-red-700">{amt < 0 ? fmt(-amt, sym) : ""}</td>
                    <td className="num font-semibold">{fmt(e.balance, sym)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-[11.5px] text-ink-soft">
        {sup ? "Paying ahead / taking back" : "Adding / withdrawing"} records a real payment on the payment account you pick (it shows on that account&apos;s statement). &ldquo;Used&rdquo; only sets earlier money against a {sup ? "purchase" : "bill"}.
      </p>
      {move && <MoveModal kind={move} side={side} contactId={contactId} name={name} max={balance} methods={methods} accounts={accounts} sym={sym} onClose={() => setMove(null)} />}
    </Card>
  );
}

/** Add funds / withdraw on the shared payment sheet: only methods that have an account, split across methods, date, note. */
function MoveModal({ kind, side, contactId, name, max, methods, accounts, sym, onClose }: { kind: "top_up" | "withdraw"; side: Side; contactId: number; name: string; max: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const sup = side === "supplier"; const topUp = kind === "top_up";
  const out = topUp ? sup : !sup; // money leaves our account
  const title = topUp ? (sup ? `Pay ${name} ahead` : `Add funds — ${name}`) : (sup ? `Take back from ${name}` : `Withdraw — ${name}`);
  const flow = topUp ? (sup ? "Money goes out of" : "Money comes into") : (sup ? "Money comes back into" : "Money goes out of");
  return (
    <CollectPaymentModal
      title={title}
      subtitle={`${flow} the account you pick; it shows on that account's statement as "Wallet ${topUp ? "top-up" : "withdrawal"} — ${name}".${topUp ? "" : ` Up to ${fmt(max, sym)} is in the wallet.`}`}
      total={topUp ? "0.00" : max.toFixed(2)} openAmount={topUp ? (sup ? "Paying ahead" : "Adding to wallet") : undefined}
      sym={sym} methods={methods} accounts={accounts}
      mode={out ? "pay" : "collect"} dated withNote canCredit={false} allowPartial allowAdvance={topUp} busy={pending}
      confirmLabel={topUp ? (sup ? "Pay ahead" : "Add funds") : (sup ? "Take back" : "Withdraw")}
      onClose={onClose}
      onConfirm={(pays, { paidAt, note }) => start(async () => {
        const input = { contactId, side, paidAt, note, lines: pays.map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: p.amount, referenceNo: p.referenceNo || null })) };
        const r = topUp ? await walletTopUp(input) : await walletWithdraw(input);
        if (!r.ok) { toast(r.error.message, "error"); return; }
        toast(`${topUp ? "Added" : "Withdrawn"} ${fmt(r.data.total, sym)} — wallet now ${fmt(r.data.balance, sym)}`);
        router.refresh(); onClose();
      })}
    />
  );
}
