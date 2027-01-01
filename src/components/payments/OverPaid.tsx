"use client";
import { useState } from "react";
import { Alert, Button, Choice, Field } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { fmt } from "@/components/documents/money";
import { AccountPick } from "./AccountPick";
import type { PaymentAccountOption, PaymentMethodOption } from "./CollectPaymentModal";

/** Edit bill (repairs, rentals): the new total is below what was paid. Keep the difference for the customer, or hand it back now. */
export function OverPaid({ over, total, keep = "Keep as advance", detail = null, canRefund, sym, methods, accounts, pending, err, onBack, onSave }: { over: string; total: string; /** what keeping it is called */ keep?: string; /** where the extra came from */ detail?: string | null; canRefund: boolean; sym: string; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; pending: boolean; err: string | null; onBack: () => void; onSave: (giveBack: { paymentMethodId: number; accountId: number | null } | null) => void }) {
  const cash = methods.filter((m) => m.kind !== "credit" && m.code !== "credit");
  const [back, setBack] = useState(false);
  const [methodId, setMethodId] = useState(String(cash[0]?.id ?? "")); const [accountId, setAccountId] = useState<number | null>(null);
  return (
    <Modal title={`${fmt(over, sym)} was paid too much`} onClose={onBack}>
      <div className="flex flex-col gap-3 text-[14px]">
        <p>The new total is {fmt(total, sym)}. What happens to the extra {fmt(over, sym)}?</p>
        {detail && <p className="text-[12.5px] text-ink-soft">{detail}</p>}
        <div className="grid grid-cols-2 gap-2"><Choice on={!back} onClick={() => setBack(false)}>{keep}</Choice>{canRefund && <Choice on={back} onClick={() => setBack(true)}>Give back now</Choice>}</div>
        {back && <>
          <Field label="Paid back by"><div className="flex flex-wrap gap-1.5">{cash.map((m) => <Choice key={m.id} on={String(m.id) === methodId} onClick={() => { setMethodId(String(m.id)); setAccountId(null); }}>{m.name}</Choice>)}</div></Field>
          <AccountPick methods={cash} accounts={accounts} methodId={Number(methodId) || null} value={accountId} onChange={setAccountId} label="From account" />
        </>}
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onBack}>Back</Button><Button disabled={pending || (back && !methodId)} onClick={() => onSave(back ? { paymentMethodId: Number(methodId), accountId } : null)}>{pending ? "Saving…" : "Save bill"}</Button></div>
      </div>
    </Modal>
  );
}
