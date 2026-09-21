"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cancelExpense, payExpenseSplit } from "@/lib/services/expenses";
import { Button } from "@/components/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { CollectPaymentModal, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";

/** Pay this expense with the payment sheet: split methods, part payment, "paid on" date. */
export function ExpensePayForm({ id, docNo, due, methods, accounts, sym }: { id: number; docNo?: string | null; due: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string }) {
  const [open, setOpen] = useState(false); const router = useRouter();
  if (due <= 0) return null;
  return (<>
    <Button variant="money" onClick={() => setOpen(true)} hotkey="F8">Pay</Button>
    {open && <ExpensePaySheet id={id} docNo={docNo} due={due} methods={methods} accounts={accounts} sym={sym} onClose={() => setOpen(false)} onDone={() => { setOpen(false); router.refresh(); }} />}
  </>);
}

export function ExpensePaySheet({ id, docNo, due, methods, accounts, sym, onClose, onDone }: { id: number; docNo?: string | null; due: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string; onClose: () => void; onDone: () => void }) {
  const [pending, start] = useTransition();
  return (
    <CollectPaymentModal
      title={`Pay expense${docNo ? ` — ${docNo}` : ""}`}
      total={due.toFixed(2)} sym={sym} methods={methods} accounts={accounts}
      mode="pay" dated canCredit={false} allowPartial busy={pending} confirmLabel="Record payment"
      onClose={onClose}
      onConfirm={(pays, { paidAt }) => start(async () => {
        const r = await payExpenseSplit({ id, paidAt, lines: pays.map((p) => ({ amount: p.amount, paymentMethodId: p.paymentMethodId, accountId: p.accountId, referenceNo: p.referenceNo || null })) });
        if (r.ok) { toast(`Payment of ${fmt(r.data.total, sym)} recorded`); onDone(); } else toast(r.error.message, "error");
      })}
    />
  );
}
export function CancelExpenseButton({ id }: { id: number }) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter();
  return (<>
    <Button variant="ghost" className="!text-red-700" onClick={() => setOpen(true)}>Cancel expense</Button>
    <ConfirmDialog open={open} title="Cancel expense" message="Cancel this expense? Its payments are removed and the money returns to the account." confirmLabel="Cancel expense" pending={pending} onCancel={() => setOpen(false)} onConfirm={() => start(async () => { const r = await cancelExpense({ id }); setOpen(false); if (r.ok) { toast("Expense cancelled"); router.refresh(); } else toast(r.error.message, "error"); })} />
  </>);
}
