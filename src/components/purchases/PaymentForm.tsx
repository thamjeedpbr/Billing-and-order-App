"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { addPurchasePayment, deletePayment } from "@/lib/services/purchases";
import { Button, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Modal } from "@/components/ui/Modal";
import { nowLocal } from "@/components/documents/money";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";

type Opt = { id: number; name: string };
export function PurchasePaymentForm({ id, due, methods, accounts, sym }: { id: number; due: number; methods: Opt[]; accounts: Opt[]; sym: string }) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter();
  const [now] = useState(nowLocal);
  const [amount, setAmount] = useState(String(due.toFixed(2))); const [err, setErr] = useState<string | null>(null);
  if (due <= 0) return null;
  if (!open) return <Button variant="money" onClick={() => setOpen(true)} hotkey="F8" data-hotkey="pay">Pay supplier</Button>;
  return (
    <Modal title="Pay supplier" onClose={() => setOpen(false)}><form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); start(async () => {
      const r = await addPurchasePayment({ id, amount: fd.get("amount"), paymentMethodId: fd.get("paymentMethodId"), accountId: fd.get("accountId") || null, paidAt: fd.get("paidAt"), referenceNo: fd.get("referenceNo") || null, note: fd.get("note") || null });
      if (r.ok) { toast(`Payment of ${sym}${amount} recorded`); setOpen(false); router.refresh(); } else setErr(r.error.message); }); }}>
      {err && <p className="text-[12px] text-red-700">{err}</p>}
      <div className="grid grid-cols-2 gap-2">
        <Field label="Amount" required><Input name="amount" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="text-right tabular-nums font-semibold" autoFocus onFocus={(e) => e.target.select()} /></Field>
        <Field label="Paid on" required><Input type="datetime-local" name="paidAt" defaultValue={now} /></Field>
        <Field label="Method" required><Select name="paymentMethodId" required>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <Field label="From account"><Select name="accountId"><option value="">—</option>{accounts.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <Field label="Reference (UPI / cheque no.)"><Input name="referenceNo" /></Field>
        <Field label="Note"><Input name="note" /></Field>
      </div>
      <div className="flex justify-end gap-1.5"><Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" variant="money" disabled={pending}>{pending ? "Saving…" : "Record payment"}</Button></div>
    </form></Modal>
  );
}

export function DeletePaymentButton({ paymentId }: { paymentId: number }) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter();
  return (<>
    <button type="button" onClick={() => setOpen(true)} className="rounded px-1.5 py-0.5 text-[12px] text-red-700 hover:bg-red-50">Remove</button>
    <ConfirmDialog open={open} title="Remove payment" message="Remove this payment? The purchase due will increase again." pending={pending} onCancel={() => setOpen(false)} onConfirm={() => start(async () => { const r = await deletePayment({ paymentId }); setOpen(false); if (r.ok) { toast("Payment removed"); router.refresh(); } else toast(r.error.message, "error"); })} />
  </>);
}
