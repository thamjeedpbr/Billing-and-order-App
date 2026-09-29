"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { fmt } from "@/components/documents/money";
import { payOpenBillsFromWallet } from "@/lib/services/sales";

/**
 * Customer wallet: their advances (money received and not set against a bill). Paying bills from it only sets that
 * earlier money against them — cash / bank books do not change. Top up = Receive payment (the extra stays in the
 * wallet); refund = Money back.
 */
export function WalletCard({ contactId, wallet, credit, openBills, openDue, sym, canPay }: { contactId: number; wallet: number; credit: number; openBills: number; openDue: number; sym: string; canPay: boolean }) {
  const router = useRouter(); const [pending, start] = useTransition(); const { ask, confirmDialog } = useConfirm();
  const covers = Math.min(wallet, openDue);
  const pay = () => start(async () => {
    if (!(await ask({ title: "Pay open bills from wallet", message: `Set ${fmt(covers, sym)} of the wallet against ${openBills} unpaid bill${openBills === 1 ? "" : "s"}, oldest first?\n\nNo new money is recorded — the advance already received is used.`, confirmLabel: "Pay from wallet", danger: false }))) return;
    const r = await payOpenBillsFromWallet({ contactId });
    if (!r.ok) return toast(r.error.message, "error");
    toast(`Paid ${fmt(r.data.total, sym)} from the wallet — ${r.data.bills.join(", ")}`);
    router.refresh();
  });
  return (
    <Card>
      {confirmDialog}
      <h2>💳 Wallet</h2>
      <div className="flex items-end justify-between gap-3">
        <div>
          <div className={`text-[22px] font-bold tabular-nums ${wallet > 0.005 ? "text-emerald-700" : "text-ink-soft"}`}>{fmt(wallet, sym)}</div>
          <div className="text-[11.5px] text-ink-soft">advance received, not yet used</div>
        </div>
        {credit > 0.005 && <div className="text-right text-[12px]"><div className="font-semibold tabular-nums">{fmt(credit, sym)}</div><div className="text-ink-soft">open credit notes</div></div>}
      </div>
      {canPay && wallet > 0.005 && openBills > 0 && (
        <Button type="button" variant="money" className="mt-3 w-full" disabled={pending} onClick={pay}>
          {pending ? "Paying…" : `Pay ${openBills} open bill${openBills === 1 ? "" : "s"} from wallet (${fmt(covers, sym)})`}
        </Button>
      )}
      <p className="mt-2 text-[11.5px] text-ink-soft">
        Used automatically as a payment option when billing this customer. Add money with <b>Receive payment</b> (anything over the dues stays here); give it back with <b>Money back</b>.
      </p>
    </Card>
  );
}
