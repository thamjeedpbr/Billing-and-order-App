"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { addPurchasePayments, deletePayment } from "@/lib/services/purchases";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { CollectPaymentModal, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";

/** Pay against this purchase with the payment sheet: split methods, part payment, "paid on" date. */
export function PurchasePaymentForm({ id, docNo, supplier, due, methods, accounts, sym }: { id: number; docNo?: string | null; supplier?: string | null; due: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string }) {
  const [open, setOpen] = useState(false); const router = useRouter();
  if (due <= 0) return null;
  return (<>
    <Button variant="money" onClick={() => setOpen(true)} hotkey="F8" data-hotkey="pay">Pay supplier</Button>
    {open && <PurchasePaySheet id={id} docNo={docNo} supplier={supplier} due={due} methods={methods} accounts={accounts} sym={sym} onClose={() => setOpen(false)} onDone={() => { setOpen(false); router.refresh(); }} />}
  </>);
}

export function PurchasePaySheet({ id, docNo, supplier, due, methods, accounts, sym, onClose, onDone }: { id: number; docNo?: string | null; supplier?: string | null; due: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string; onClose: () => void; onDone: () => void }) {
  const [pending, start] = useTransition();
  return (
    <CollectPaymentModal
      title={`Pay supplier${docNo ? ` — ${docNo}` : ""}`} subtitle={supplier ?? undefined}
      total={due.toFixed(2)} sym={sym} methods={methods} accounts={accounts}
      mode="pay" dated canCredit={false} allowPartial busy={pending} confirmLabel="Record payment"
      onClose={onClose}
      onConfirm={(pays, { paidAt }) => start(async () => {
        const r = await addPurchasePayments({ id, paidAt, lines: pays.map((p) => ({ amount: p.amount, paymentMethodId: p.paymentMethodId, accountId: p.accountId, referenceNo: p.referenceNo || null })) });
        if (r.ok) { toast(`Payment of ${fmt(r.data.total, sym)} recorded`); onDone(); } else toast(r.error.message, "error");
      })}
    />
  );
}

export function DeletePaymentButton({ paymentId }: { paymentId: number }) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter();
  return (<>
    <button type="button" onClick={() => setOpen(true)} className="rounded px-1.5 py-0.5 text-[12px] text-red-700 hover:bg-red-50">Remove</button>
    <ConfirmDialog open={open} title="Remove payment" message="Remove this payment? The purchase due will increase again." pending={pending} onCancel={() => setOpen(false)} onConfirm={() => start(async () => { const r = await deletePayment({ paymentId }); setOpen(false); if (r.ok) { toast("Payment removed"); router.refresh(); } else toast(r.error.message, "error"); })} />
  </>);
}
