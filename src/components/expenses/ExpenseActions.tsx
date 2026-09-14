"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cancelExpense, payExpense } from "@/lib/services/expenses";
import { Button, Field, Input, Select } from "@/components/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";
import { Modal } from "@/components/ui/Modal";
import { nowLocal } from "@/components/documents/money";

type Opt = { id: number; name: string };
export function ExpensePayForm({ id, due, methods, accounts }: { id: number; due: number; methods: Opt[]; accounts: Opt[] }) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter(); const [now] = useState(nowLocal);
  if (due <= 0) return null;
  if (!open) return <Button variant="money" onClick={() => setOpen(true)} hotkey="F8">Pay</Button>;
  return (
    <Modal title="Pay expense" onClose={() => setOpen(false)}><form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); start(async () => { const r = await payExpense({ id, amount: fd.get("amount"), paymentMethodId: fd.get("paymentMethodId"), accountId: fd.get("accountId") || null, paidAt: fd.get("paidAt"), referenceNo: fd.get("referenceNo") || null }); if (r.ok) { toast("Payment recorded"); setOpen(false); router.refresh(); } else toast(r.error.message, "error"); }); }}>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Amount" required><Input name="amount" defaultValue={due.toFixed(2)} inputMode="decimal" className="text-right tabular-nums" autoFocus /></Field>
        <Field label="Paid on" required><Input type="datetime-local" name="paidAt" defaultValue={now} /></Field>
        <Field label="Method" required><Select name="paymentMethodId" required>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <Field label="From account"><Select name="accountId"><option value="">—</option>{accounts.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <Field label="Reference"><Input name="referenceNo" /></Field>
      </div>
      <div className="flex justify-end gap-1.5"><Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" variant="money" disabled={pending}>Record payment</Button></div>
    </form></Modal>
  );
}
export function CancelExpenseButton({ id }: { id: number }) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter();
  return (<>
    <Button variant="ghost" className="!text-red-700" onClick={() => setOpen(true)}>Cancel expense</Button>
    <ConfirmDialog open={open} title="Cancel expense" message="Cancel this expense? Its payments are removed and the money returns to the account." confirmLabel="Cancel expense" pending={pending} onCancel={() => setOpen(false)} onConfirm={() => start(async () => { const r = await cancelExpense({ id }); setOpen(false); if (r.ok) { toast("Expense cancelled"); router.refresh(); } else toast(r.error.message, "error"); })} />
  </>);
}
