"use client";
import { useEffect, useState, useTransition } from "react";
import { changePurchaseStatus, purchaseCancelInfo } from "@/lib/services/purchases";
import { fmt } from "@/components/documents/money";
import { Button, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";

type Info = Awaited<ReturnType<typeof purchaseCancelInfo>>;
type Money = "refund" | "advance" | "apply";

/**
 * Cancel a purchase (the purchase twin of CancelSaleDialog): received stock is reversed, and when something was paid
 * the user chooses what happens to it — the supplier pays it back, it stays as our advance with them, or it pays their
 * other open bills.
 */
export function CancelPurchaseDialog({ id, sym, onClose, onDone }: { id: number; sym: string; onClose: () => void; onDone: () => void }) {
  const [info, setInfo] = useState<Info | undefined>(undefined);
  const [money, setMoney] = useState<Money>("refund");
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  useEffect(() => {
    let live = true;
    purchaseCancelInfo(id).then((i) => {
      if (!live) return;
      setInfo(i);
      if (i && i.hasSupplier && Number(i.paid) > 0.005) setMoney(Number(i.otherDue) > 0.005 ? "apply" : "advance");
    }, () => live && setInfo(null));
    return () => { live = false; };
  }, [id]);
  const paid = Number(info?.paid ?? 0), otherDue = Number(info?.otherDue ?? 0);
  const who = info?.supplier ?? "the supplier";
  const received = info?.status === "received" || info?.status === "partially_received";
  const opt = (value: Money, title: string, body: React.ReactNode, disabled = false) => (
    <label className={`flex cursor-pointer gap-2.5 rounded-lg border px-3 py-2.5 ${money === value ? "border-brand bg-brand-soft" : "border-line"} ${disabled ? "cursor-not-allowed opacity-50" : "hover:border-brand-2"}`}>
      <input type="radio" name="money" className="mt-0.5" checked={money === value} disabled={disabled} onChange={() => setMoney(value)} />
      <span><span className="block text-[13px] font-semibold">{title}</span><span className="block text-[12px] text-ink-soft">{body}</span></span>
    </label>
  );
  return (
    <Modal title={`Cancel purchase ${info?.docNo ?? ""}`} onClose={onClose}>
      {info === undefined ? <p className="py-6 text-center text-[13px] text-ink-soft">Loading…</p> : info === null ? <p className="py-6 text-center text-[13px] text-red-700">Purchase not found.</p> : (
        <div className="flex flex-col gap-3">
          <p className="text-[13px]">{received ? <>The received stock is taken back out. Not possible if any of it was already sold or used, or if items were returned to the supplier — cancel those returns first.</> : <>Nothing has been received yet, so stock does not change.</>} The purchase number stays, marked <b>cancelled</b>.</p>
          {paid > 0.005 && (<>
            <div className="text-[12px] font-semibold uppercase tracking-wider text-ink-soft">{fmt(paid, sym)} was paid on this purchase — what happens to it?</div>
            {opt("refund", "Supplier pays it back", <>{who} returns {fmt(paid, sym)}; it goes back into your cash / bank.</>)}
            {info.hasSupplier && opt("apply", "Use it for their other bills", otherDue > 0.005
              ? <>Pays {fmt(Math.min(paid, otherDue), sym)} of the {fmt(otherDue, sym)} you still owe {who}, oldest first{paid > otherDue ? <> — the other {fmt(paid - otherDue, sym)} stays as advance</> : null}.</>
              : <>You owe them nothing else.</>, otherDue <= 0.005)}
            {info.hasSupplier && opt("advance", "Keep as advance with the supplier", <>{fmt(paid, sym)} stays with {who} for your next purchases, or for them to pay back later.</>)}
          </>)}
          <label className="text-[12px] font-medium text-ink-soft">Reason (optional)
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. order not delivered" className="mt-1" />
          </label>
          <div className="flex justify-end gap-1.5">
            <Button type="button" variant="secondary" onClick={onClose}>Back</Button>
            <Button type="button" variant="danger" disabled={pending} onClick={() => start(async () => {
              try {
                const r = await changePurchaseStatus({ id, to: "cancelled", reason: reason.trim() || null, money: paid > 0.005 ? money : "refund" });
                if (r.ok) { toast(paid > 0.005 ? (money === "refund" ? "Purchase cancelled — supplier to pay it back" : money === "apply" ? "Purchase cancelled — payment used for their other bills" : "Purchase cancelled — payment kept as advance") : "Purchase cancelled"); onDone(); }
                else toast(r.error.message, "error");
              } catch { toast("Could not reach the server. Check the connection and try again.", "error"); }
            })}>{pending ? "Cancelling…" : "Cancel purchase"}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
