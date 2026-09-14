"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { addSalePayment, cancelSale } from "@/lib/services/sales";
import { Button, Field, Input, Select } from "@/components/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";
import { Modal } from "@/components/ui/Modal";
import { nowLocal } from "@/components/documents/money";

type Opt = { id: number; name: string };
export function SalePayForm({ id, due, methods, accounts, sym }: { id: number; due: number; methods: Opt[]; accounts: Opt[]; sym: string }) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter(); const [now] = useState(nowLocal);
  if (due <= 0.005) return null;
  if (!open) return <Button variant="money" onClick={() => setOpen(true)} hotkey="F8">Receive payment</Button>;
  return (
    <Modal title="Receive payment" onClose={() => setOpen(false)}><form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); start(async () => { const r = await addSalePayment({ id, amount: fd.get("amount"), paymentMethodId: fd.get("paymentMethodId"), accountId: fd.get("accountId") || null, paidAt: fd.get("paidAt"), referenceNo: fd.get("referenceNo") || null }); if (r.ok) { toast(`Received ${sym}${fd.get("amount")}`); setOpen(false); router.refresh(); } else toast(r.error.message, "error"); }); }}>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Amount" required><Input name="amount" defaultValue={due.toFixed(2)} inputMode="decimal" className="text-right font-semibold tabular-nums" autoFocus /></Field>
        <Field label="Received on" required><Input type="datetime-local" name="paidAt" defaultValue={now} /></Field>
        <Field label="Method" required><Select name="paymentMethodId" required>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <Field label="Into account"><Select name="accountId"><option value="">—</option>{accounts.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <Field label="Reference"><Input name="referenceNo" /></Field>
      </div>
      <div className="flex justify-end gap-1.5"><Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" variant="money" disabled={pending}>Record</Button></div>
    </form></Modal>
  );
}
export function CancelSaleButton({ id }: { id: number }) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter();
  return (<>
    <Button variant="ghost" className="!text-red-700" onClick={() => setOpen(true)}>Cancel invoice</Button>
    <ConfirmDialog open={open} title="Cancel invoice" message="Cancel this invoice? Stock returns to the batches it came from and its payments are removed." confirmLabel="Cancel invoice" pending={pending} onCancel={() => setOpen(false)} onConfirm={() => start(async () => { const r = await cancelSale({ id, reason: null }); setOpen(false); if (r.ok) { toast("Invoice cancelled"); router.refresh(); } else toast(r.error.message, "error"); })} />
  </>);
}
export function PrintButton({ id }: { id: number }) { return <Button variant="secondary" onClick={() => window.open(`/print/sales/${id}`, "_blank", "width=420,height=700")}>Print receipt</Button>; }
