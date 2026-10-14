"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { cancelPurchaseReturn, cancelSaleReturn } from "@/lib/services/returns";

/** Cancel one credit / debit note from its invoice's / purchase's Returns card (return-post.ts). */
export function CancelReturnButton({ id, docNo, kind }: { id: number; docNo: string | null; kind: "sale_return" | "purchase_return" }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [pending, start] = useTransition();
  const sale = kind === "sale_return";
  const go = async () => {
    const ok = await ask({
      title: `Cancel ${sale ? "credit" : "debit"} note ${docNo ?? ""}`.trim(),
      message: sale
        ? "The returned items go back out of stock, any refund paid for this note is removed from the cash book, and the invoice is due again for what the note had cleared."
        : "The returned items come back into stock, any refund received for this note is removed from the cash book, and the purchase is owed again for what the note had cleared.",
      confirmLabel: "Cancel return",
    });
    if (!ok) return;
    start(async () => {
      const res = await (sale ? cancelSaleReturn : cancelPurchaseReturn)({ id, reason: null });
      if (!res.ok) { toast(res.error.message, "error"); return; }
      toast("Return cancelled"); router.refresh();
    });
  };
  return (<>
    <button type="button" onClick={() => void go()} disabled={pending} className="text-[11.5px] font-medium text-red-700 hover:underline disabled:opacity-50">{pending ? "Cancelling…" : "Cancel"}</button>
    {confirmDialog}
  </>);
}
