"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { correctPurchasePayment, correctSalePayment } from "@/lib/services/payment-correct-actions";
import type { FixablePayment } from "@/lib/services/payment-correct";
import { Alert, Button, Choice, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "./CollectPaymentModal";
import { accountFor } from "./AccountPick";

/** Fix payment (modules/payments.md §Fix payment): the wrong method, account, amount or reference on a bill's payment. */
export function FixPaymentButton({ fix, type, methods, accounts, sym }: { fix: FixablePayment; type: "sale" | "purchase"; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string }) {
  const [open, setOpen] = useState(false);
  return (<>
    <button type="button" onClick={() => setOpen(true)} className="rounded px-1.5 py-0.5 text-[12px] text-brand hover:bg-brand-soft max-sm:min-h-11">Fix</button>
    {open && <FixPaymentModal fix={fix} type={type} methods={methods} accounts={accounts} sym={sym} onClose={() => setOpen(false)} />}
  </>);
}

export function FixPaymentModal({ fix, type, methods, accounts, sym, onClose, onSaved, top }: { /** opened over a counter sheet */ top?: boolean; /** instead of reloading the page */ onSaved?: () => void; fix: FixablePayment; type: "sale" | "purchase"; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const real = methods.filter((m) => m.kind !== "credit");
  const [methodId, setMethodId] = useState(fix.methodId); const [accountId, setAccountId] = useState<number | null>(fix.accountId);
  const [amount, setAmount] = useState(String(Number(fix.amount))); const [referenceNo, setReferenceNo] = useState(fix.referenceNo ?? "");
  const [reason, setReason] = useState(""); const [err, setErr] = useState<string | null>(null);
  const method = real.find((m) => m.id === methodId);
  const fit = method ? getAccountsForMethod(method, accounts) : [];
  const rest = accounts.filter((a) => !fit.some((f) => f.id === a.id));
  const changed = methodId !== fix.methodId || accountId !== fix.accountId || Math.abs(Number(amount) - Number(fix.amount)) > 0.004 || (referenceNo.trim() || null) !== fix.referenceNo;
  const save = () => start(async () => {
    setErr(null);
    const r = await (type === "sale" ? correctSalePayment : correctPurchasePayment)({ documentId: fix.documentId, paymentId: fix.paymentId, amount, paymentMethodId: methodId, accountId, referenceNo: referenceNo || null, reason });
    if (!r.ok) { setErr(Object.values(r.error.fieldErrors ?? {})[0]?.[0] ?? r.error.message); return; }
    toast(`${r.data.adjusted ? "Payment corrected with entries dated today" : "Payment corrected"}${Number(r.data.due) > 0.005 ? ` — ${fmt(r.data.due, sym)} due` : ""}`);
    onClose(); if (onSaved) onSaved(); else router.refresh();
  });
  return (
    <Modal title="Fix payment" onClose={onClose} top={top}>
      <div className="flex flex-col gap-3 text-left text-[14px] text-ink">
        <Field label="Paid by"><div className="flex flex-wrap gap-1.5">{real.map((m) => <Choice key={m.id} on={m.id === methodId} onClick={() => { setMethodId(m.id); setAccountId(m.id === fix.methodId ? fix.accountId : accountFor(m, accounts)); }}>{m.name}</Choice>)}</div></Field>
        <Field label={type === "sale" ? "Into account" : "From account"}>
          <Select value={accountId ?? ""} onChange={(e) => setAccountId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">Usual account</option>
            {accountId != null && !accounts.some((a) => a.id === accountId) && <option value={accountId}>Account used now</option>}
            {fit.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            {rest.length > 0 && fit.length > 0 && <option disabled>──────────</option>}
            {rest.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
          <Field label={`Amount (${sym})`} hint={fix.amountLocked ? "Can't change: part of it is used elsewhere, or the bill has a return" : "Lower leaves the rest due"}><Input type="number" min="0.01" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={fix.amountLocked} /></Field>
          <Field label="Reference no."><Input value={referenceNo} maxLength={100} onChange={(e) => setReferenceNo(e.target.value)} /></Field>
        </div>
        <Field label="Why is it changed?" required><Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="e.g. It was UPI, not cash" /></Field>
        {fix.adjusts && <Alert tone="info">That day is already closed, so it stays as it was. The accounts are corrected with entries dated today.</Alert>}
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button disabled={pending || !changed || reason.trim().length < 3 || !(Number(amount) > 0)} onClick={save}>{pending ? "Saving…" : "Save"}</Button></div>
      </div>
    </Modal>
  );
}
