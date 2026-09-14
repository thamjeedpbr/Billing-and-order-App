"use client";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { expenseFormAction } from "@/lib/services/expenses";
import { Alert, Button, Card, Checkbox, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";

type Opt = { id: number; name: string };
export function ExpenseForm({ categories, locations, methods, accounts, staff, contacts, defaultLocationId, sym, canPay }: { categories: Opt[]; locations: Opt[]; methods: Opt[]; accounts: Opt[]; staff: Opt[]; contacts: Opt[]; defaultLocationId: number | null; sym: string; canPay: boolean }) {
  const [state, formAction, pending] = useActionState(expenseFormAction, null);
  const router = useRouter();
  useEffect(() => { if (state?.ok) { toast(`Expense ${state.data.docNo} saved`); router.push("/expenses"); } }, [state, router]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const [amount, setAmount] = useState(""); const [tax, setTax] = useState(""); const [payNow, setPayNow] = useState(canPay);
  const total = Number(amount || 0) + Number(tax || 0);
  return (
    <form action={formAction} data-hotkey-form className="contents">
      <EditorLayout backHref="/expenses" title="New expense" subtitle="Rent, salaries, transport, electricity…" hints={[["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Payment">
            <Checkbox name="payNow" label="Paid now" checked={payNow} onChange={(e) => setPayNow(e.target.checked)} disabled={!canPay} />
            {payNow ? <>
              <Field label="Method" required error={err?.fieldErrors?.paymentMethodId}><Select name="paymentMethodId" required>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
              <Field label="From account"><Select name="accountId"><option value="">—</option>{accounts.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
              <Field label="Payment reference"><Input name="paymentRef" /></Field>
            </> : <p className="text-[12px] text-ink-soft">Saved as unpaid — pay it later from the expense page.</p>}
          </SideSection>
          <SideSection title="Who"><Field label="Paid to (supplier / vendor)"><Select name="contactId"><option value="">—</option>{contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field><Field label="Expense for (staff)" hint="e.g. salary, advance, travel"><Select name="expenseForUserId"><option value="">—</option>{staff.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field></SideSection>
        </>}
        footer={<div className="flex flex-col gap-2"><div className="flex items-end justify-between"><span className="text-[12.5px] font-semibold text-ink-soft">Total</span><span className="text-[26px] font-semibold leading-none tabular-nums text-red-700">{fmt(total, sym)}</span></div>
          <div className="grid grid-cols-5 gap-2"><LinkButton href="/expenses" variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" disabled={pending || total <= 0} hotkey="Ctrl+S" className="col-span-3">{pending ? "Saving…" : "Save expense"}</Button></div></div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
        <Card className="flex flex-col gap-3">
          <h2>Expense</h2>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Category" required error={err?.fieldErrors?.expenseCategoryId}><Select name="expenseCategoryId" required autoFocus><option value="">— pick —</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="Location" required error={err?.fieldErrors?.locationId}><Select name="locationId" defaultValue={defaultLocationId ?? ""} required>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Amount" required error={err?.fieldErrors?.amount}><Input name="amount" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="text-right text-[15px] font-semibold tabular-nums" /></Field>
            <Field label="Tax (if any)"><Input name="taxAmount" value={tax} onChange={(e) => setTax(e.target.value)} inputMode="decimal" className="text-right tabular-nums" /></Field>
            <Field label="Date" required><Input type="date" name="docDate" defaultValue={new Date().toISOString().slice(0, 10)} required /></Field>
          </div>
          <Field label="Bill / reference no."><Input name="referenceNo" /></Field>
          <Field label="Notes"><Textarea name="notes" rows={3} placeholder="What was it for?" /></Field>
        </Card>
      </EditorLayout>
    </form>
  );
}
