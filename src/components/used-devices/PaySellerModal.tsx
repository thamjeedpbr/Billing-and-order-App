"use client";
import { MultiPayField, splitProblem, type SplitLine } from "@/components/payments/MultiPay";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { paySeller } from "@/app/(app)/used-devices/actions";
import { AccountPick, type MethodLite } from "@/components/payments/AccountPick";
import type { PaymentAccountOption } from "@/components/payments/CollectPaymentModal";

/** Pay the seller what is still due on a used buy (list row action and the phone's page). */
export function PaySellerModal({ serialId, due, total, sym, methods, accounts = [], onClose }: { serialId: number; due: number; total?: string | number | null; sym: string; methods: MethodLite[]; accounts?: PaymentAccountOption[]; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [amount, setAmount] = useState(due.toFixed(2));
  const [methodId, setMethodId] = useState<number | null>(methods[0]?.id ?? null);
  const [accountId, setAccountId] = useState<number | null>(null);
  const [ref, setRef] = useState("");
  const [split, setSplit] = useState<SplitLine[] | null>(null); // Multi-pay
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const save = () => start(async () => {
    setErrors({}); setMsg(null);
    const r = await paySeller({ serialId, amount, split, paymentMethodId: methodId ?? "", accountId, referenceNo: ref || null });
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); setMsg(r.error.message); return; }
    toast(`Paid ${fmt(r.data.paid, sym)} to the seller`); onClose(); router.refresh();
  });
  return (
    <Modal title="Pay the seller" onClose={onClose} width="w-[420px]">
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
        {msg && <Alert>{msg}</Alert>}
        <p className="text-[12.5px] text-ink-soft">Still due: <b className="text-ink">{fmt(due, sym)}</b>{total != null ? <> of {fmt(total, sym)}</> : null}</p>
        <Field label="Amount" required error={errors.amount}><Input type="number" step="any" min={0} max={due} value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></Field>
        {!split && <><div className="grid grid-cols-2 gap-2">
          <Field label="Paid with" error={errors.paymentMethodId}><Select value={methodId ?? ""} onChange={(e) => setMethodId(Number(e.target.value) || null)}>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
          <Field label="Reference"><Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="UPI ref / cheque no." /></Field>
        </div>
        <AccountPick methods={methods} accounts={accounts} methodId={methodId} value={accountId} onChange={setAccountId} label="From account" error={errors.accountId?.[0]} /></>}
        <MultiPayField split={split} total={String(Number(amount) || 0)} sym={sym} methods={methods} accounts={accounts} paying onSplit={(l, sum) => { setSplit(l); if (l && !(Number(amount) > 0)) setAmount(sum); }} />
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={pending || !!splitProblem(split, Number(amount) || 0, sym)}>{pending ? "Saving…" : "Pay"}</Button></div>
      </form>
    </Modal>
  );
}
