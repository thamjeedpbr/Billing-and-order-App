"use client";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { openSalePrint, type SalePrintFormat } from "@/lib/print-sale";
import { useRouter } from "next/navigation";
import { addSalePayments, cancelSale, saleCancelInfo, printSaleOnNetworkPrinter } from "@/lib/services/sales";
import { requestBillCancel } from "@/lib/services/conflicts-actions";
import { fmt } from "@/components/documents/money";
import { Button, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { SimplePaySheet } from "@/components/pos/simple/SimplePaySheet";

import {
  CollectPaymentModal,
  type PaymentMethodOption,
  type PaymentAccountOption,
  type PaymentCustomerInfo,
} from "@/components/payments/CollectPaymentModal";

export function SalePayForm({ id, docNo, due, methods, accounts, customer, sym, label, className, hotkey = true }: { id: number; docNo?: string | null; due: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; customer?: PaymentCustomerInfo | null; sym: string;
  /** The phone bar's copy: its own label and size, no F8 hint */ label?: ReactNode; className?: string; hotkey?: boolean }) {
  const [open, setOpen] = useState(false); const router = useRouter();
  if (due <= 0.005) return null;
  return (<>
    <Button variant="money" onClick={() => setOpen(true)} hotkey={hotkey ? "F8" : undefined} className={className}>{label ?? "Receive payment"}</Button>
    {open && <SalePaySheet id={id} docNo={docNo} due={due} methods={methods} accounts={accounts} customer={customer} sym={sym} onClose={() => setOpen(false)} onDone={() => { setOpen(false); router.refresh(); }} />}
  </>);
}

/** Collect against one invoice with the payment sheet (split, part payment, date). All lines post in one transaction. */
export function SalePaySheet({ id, docNo, due, methods, accounts, customer, sym, simple = false, onClose, onDone }: { /** Simple POS: the big-type pay sheet */ simple?: boolean; id: number; docNo?: string | null; due: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; customer?: PaymentCustomerInfo | null; sym: string; onClose: () => void; onDone: () => void }) {
  const [pending, start] = useTransition();
  const Pay = simple ? SimplePaySheet : CollectPaymentModal;
  return (
    <Pay
      title={`Collect payment — ${docNo ?? `Invoice #${id}`}`} subtitle={customer?.name}
      total={due.toFixed(2)} sym={sym} methods={methods} accounts={accounts} customer={customer}
      zIndex="z-[170]" canCredit={false} allowPartial dated busy={pending} confirmLabel="Record payment" wallet points={{ billId: id }}
      onClose={onClose}
      onConfirm={(pays, { paidAt, wallet, points }) => start(async () => {
        const r = await addSalePayments({ id, paidAt, walletAmount: wallet, points: points ?? 0, lines: pays.map((p) => ({ amount: p.amount, paymentMethodId: p.paymentMethodId, accountId: p.accountId, referenceNo: p.referenceNo || null })) });
        if (r.ok) {
          const parts = [Number(r.data.wallet) > 0 && `${fmt(r.data.wallet, sym)} from wallet`, Number(r.data.points) > 0 && `${fmt(r.data.points, sym)} in points`].filter(Boolean).join(", ");
          toast(`Received ${fmt(r.data.total, sym)}${parts ? ` (${parts})` : ""}`); onDone();
        } else toast(r.error.message, "error");
      })}
    />
  );
}
export function CancelSaleButton({ id, sym, owner = null }: { id: number; sym: string; /** another node made it: ask it instead */ owner?: string | null }) {
  const [open, setOpen] = useState(false); const router = useRouter();
  return (<>
    <Button variant="ghost" className="!text-red-700" onClick={() => setOpen(true)}>Cancel invoice</Button>
    {open && <CancelSaleDialog id={id} sym={sym} owner={owner} onClose={() => setOpen(false)} onDone={() => { setOpen(false); router.refresh(); }} />}
  </>);
}

type CancelInfo = NonNullable<Awaited<ReturnType<typeof saleCancelInfo>>>;
/**
 * Cancel a billed invoice. Stock always goes back to its batches; the money is the user's choice: refund it, set it
 * against the customer's other unpaid invoices, or keep it as their advance. A walk-in can only be refunded.
 */
export function CancelSaleDialog({ id, sym, owner = null, onClose, onDone }: { id: number; sym: string; owner?: string | null; onClose: () => void; onDone: () => void }) {
  const ownerName = owner === "W" ? "the website" : `PC ${owner}`;
  const [info, setInfo] = useState<CancelInfo | null | undefined>(undefined);
  const [money, setMoney] = useState<"refund" | "advance" | "apply">("refund");
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  useEffect(() => {
    let live = true;
    saleCancelInfo(id).then((i) => {
      if (!live) return;
      setInfo(i);
      if (i && !i.walkIn && Number(i.paid) > 0.005) setMoney(Number(i.otherDue) > 0.005 ? "apply" : "advance");
    }, () => live && setInfo(null));
    return () => { live = false; };
  }, [id]);
  const paid = Number(info?.paid ?? 0), otherDue = Number(info?.otherDue ?? 0);
  const opt = (value: typeof money, title: string, body: React.ReactNode, disabled = false) => (
    <label className={`flex cursor-pointer gap-2.5 rounded-lg border px-3 py-2.5 ${money === value ? "border-brand bg-brand-soft" : "border-line"} ${disabled ? "cursor-not-allowed opacity-50" : "hover:border-brand-2"}`}>
      <input type="radio" name="money" className="mt-0.5" checked={money === value} disabled={disabled} onChange={() => setMoney(value)} />
      <span><span className="block text-[13px] font-semibold">{title}</span><span className="block text-[12px] text-ink-soft">{body}</span></span>
    </label>
  );
  return (
    <Modal title={`Cancel invoice ${info?.docNo ?? ""}`} onClose={onClose}>
      {info === undefined ? <p className="py-6 text-center text-[13px] text-ink-soft">Loading…</p> : info === null ? <p className="py-6 text-center text-[13px] text-red-700">Invoice not found.</p> : (
        <div className="flex flex-col gap-3">
          {owner && <p className="rounded-md border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[12.5px] text-accent-2">This bill was made on {ownerName} — only it can cancel it. Sending asks {ownerName}: it shows on Settings › Conflicts on every PC, and is cancelled there as you choose below.</p>}
          <p className="text-[13px]">Stock goes back to the batches it came from. The invoice number stays, marked <b>cancelled</b>. Not possible if items were returned — cancel those returns first.</p>
          {Number(info?.points ?? 0) > 0.005 && <p className="text-[13px] text-ink-soft">{fmt(info!.points, sym)} was paid with points. Those points go back to the customer.</p>}
          {paid > 0.005 && (<>
            <div className="text-[12px] font-semibold uppercase tracking-wider text-ink-soft">{fmt(paid, sym)} was paid on this invoice — what happens to it?</div>
            {opt("refund", "Refund to the customer", <>{fmt(paid, sym)} goes back to {info.walkIn ? "the customer" : info.customer}; it comes off your cash / bank.</>)}
            {!info.walkIn && opt("apply", "Apply to their other dues", otherDue > 0.005
              ? <>Settles {fmt(Math.min(paid, otherDue), sym)} of their {fmt(otherDue, sym)} unpaid bills, oldest first{paid > otherDue ? <> — the other {fmt(paid - otherDue, sym)} stays as advance</> : null}.</>
              : <>They have no other unpaid bills.</>, otherDue <= 0.005)}
            {!info.walkIn && opt("advance", "Keep as advance (wallet)", <>{fmt(paid, sym)} stays on {info.customer}&apos;s account for their next bills, or to refund later.</>)}
            {info.walkIn && <p className="text-[12px] text-ink-soft">A walk-in customer has no account, so the money can only be refunded.</p>}
          </>)}
          <label className="text-[12px] font-medium text-ink-soft">Reason (optional)
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. billed by mistake" className="mt-1" />
          </label>
          <div className="flex justify-end gap-1.5">
            <Button type="button" variant="secondary" onClick={onClose}>Back</Button>
            <Button type="button" variant="danger" disabled={pending} onClick={() => start(async () => {
              if (owner) {
                const q = await requestBillCancel({ docId: id, note: reason.trim() || null, money: paid > 0.005 ? money : "refund" });
                if (q.ok) { toast(`Asked ${ownerName} to cancel it`); onDone(); } else toast(q.error.message, "error");
                return;
              }
              const r = await cancelSale({ id, reason: reason.trim() || null, money: paid > 0.005 ? money : "refund" });
              if (r.ok) { toast(paid > 0.005 ? (money === "refund" ? "Invoice cancelled — payment refunded" : money === "apply" ? "Invoice cancelled — payment set against other dues" : "Invoice cancelled — payment kept as advance") : "Invoice cancelled"); onDone(); }
              else toast(r.error.message, "error");
            })}>{pending ? (owner ? "Sending…" : "Cancelling…") : owner ? `Ask ${ownerName} to cancel` : "Cancel invoice"}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
/** Prints in the sale's own layout (POS → receipt, table view → A4) with a one-click switch to the other one. */
/** Phone bar: one square print button in the bill's usual format (A4 / receipt is in the ⋯ sheet). */
export function PrintIconButton({ id, format }: { id: number; format: SalePrintFormat }) {
  return (
    <Button variant="secondary" aria-label={format === "a4" ? "Print invoice" : "Print receipt"} title={format === "a4" ? "Print invoice" : "Print receipt"} className="!h-12 !w-12 shrink-0 !px-0" onClick={() => openSalePrint(id, format)}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5"><path d="M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6z" /></svg>
    </Button>
  );
}

export function PrintButton({ id, format }: { id: number; format: SalePrintFormat }) {
  const other: SalePrintFormat = format === "a4" ? "receipt" : "a4";
  return (
    <span className="inline-flex">
      <Button variant="secondary" className="rounded-r-none" onClick={() => openSalePrint(id, format)}>{format === "a4" ? "Print invoice" : "Print receipt"}</Button>
      <Button variant="secondary" className="-ml-px rounded-l-none !px-2 text-[11.5px] text-ink-soft" title={other === "a4" ? "Print as an A4 invoice" : "Print as an 80 mm receipt"} onClick={() => openSalePrint(id, other, true)}>{other === "a4" ? "A4" : "Receipt"}</Button>
    </span>
  );
}

/** Sends the bill to a shop thermal printer (network / print agent) as an ESC/POS receipt — used phones print their margin-scheme note. */
export function NetworkPrintButton({ id, printers }: { id: number; printers: Array<{ id: number; name: string }> }) {
  const [busy, start] = useTransition();
  const [pick, setPick] = useState(printers[0]?.id ?? 0);
  if (!printers.length) return null;
  const send = () => start(async () => {
    const r = await printSaleOnNetworkPrinter({ id, printerId: pick });
    if (r.ok) toast(`Sent to ${printers.find((p) => p.id === pick)?.name ?? "the printer"}`, "success");
    else toast(r.error.message, "error");
  });
  return (
    <div className="inline-flex">
      {printers.length > 1 && (
        <select value={pick} onChange={(e) => setPick(Number(e.target.value))} aria-label="Printer"
          className="h-[34px] rounded-l-lg border border-line bg-white px-2 text-[13px] text-ink">
          {printers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      )}
      <Button variant="secondary" disabled={busy} onClick={send} className={printers.length > 1 ? "-ml-px rounded-l-none" : ""}
        title={printers.length > 1 ? "Print a receipt on the chosen shop printer" : `Print a receipt on ${printers[0]!.name}`}>
        {busy ? "Sending…" : "Thermal print"}
      </Button>
    </div>
  );
}
