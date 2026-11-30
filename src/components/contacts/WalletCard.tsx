"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { fmt } from "@/components/documents/money";
import { payOpenBillsFromWallet } from "@/lib/services/sales";
import { payOpenPurchasesFromWallet } from "@/lib/services/purchases";

/**
 * Wallet: a customer's advances (money received, not set against a bill) or a supplier's (money we paid them ahead).
 * Paying bills from it only sets that earlier money against them — cash / bank books do not change. Top up = Receive
 * payment / Pay supplier (the extra stays in the wallet); give it back = Money back.
 */
export function WalletCard({ side = "customer", contactId, wallet, credit, openBills, openDue, sym, canPay }: { side?: "customer" | "supplier"; contactId: number; wallet: number; credit: number; openBills: number; openDue: number; sym: string; canPay: boolean }) {
  const sup = side === "supplier"; const bill = sup ? "purchase" : "bill";
  const router = useRouter(); const [pending, start] = useTransition(); const { ask, confirmDialog } = useConfirm();
  const covers = Math.min(wallet, openDue);
  // Ask before the transition: a dialog opened inside one is held back until the transition ends, so it never shows.
  const pay = async () => {
    if (!(await ask({ title: `Pay open ${bill}s from wallet`, message: `Set ${fmt(covers, sym)} of the wallet against ${openBills} unpaid ${bill}${openBills === 1 ? "" : "s"}, oldest first?\n\nNo new money is recorded — the advance ${sup ? "already paid to them" : "already received"} is used.`, confirmLabel: "Pay from wallet", danger: false }))) return;
    start(async () => {
      const r = sup ? await payOpenPurchasesFromWallet({ contactId }) : await payOpenBillsFromWallet({ contactId });
      if (!r.ok) return toast(r.error.message, "error");
      toast(`Paid ${fmt(r.data.total, sym)} from the wallet — ${r.data.bills.join(", ")}`);
      router.refresh();
    });
  };
  return (
    <Card>
      {confirmDialog}
      <h2>💳 Wallet</h2>
      <div className="flex items-end justify-between gap-3">
        <div>
          <div className={`text-[22px] font-bold tabular-nums ${wallet > 0.005 ? "text-accent" : "text-ink-soft"}`}>{fmt(wallet, sym)}</div>
          <div className="text-[11.5px] text-ink-soft">{sup ? "advance paid to them, not yet used" : "advance received, not yet used"}</div>
        </div>
        {credit > 0.005 && <div className="text-right text-[12px]"><div className="font-semibold tabular-nums">{fmt(credit, sym)}</div><div className="text-ink-soft">open {sup ? "debit" : "credit"} notes</div></div>}
      </div>
      {canPay && wallet > 0.005 && openBills > 0 && (
        <Button type="button" variant="money" className="mt-3 w-full" disabled={pending} onClick={pay}>
          {pending ? "Paying…" : `Pay ${openBills} open ${bill}${openBills === 1 ? "" : "s"} from wallet (${fmt(covers, sym)})`}
        </Button>
      )}
      <a href="?tab=wallet" className="mt-2 block text-[12px] font-medium text-brand hover:underline">View wallet history · add / withdraw →</a>
      <p className="mt-1 text-[11.5px] text-ink-soft">
        {sup
          ? <>Offered as a way to pay on <b>Pay supplier</b>. Add to it by paying them ahead (anything over what is due stays here); take it back with <b>Money back</b>.</>
          : <>Used automatically as a payment option when billing this customer. Add money with <b>Receive payment</b> (anything over the dues stays here); give it back with <b>Money back</b>.</>}
      </p>
    </Card>
  );
}
