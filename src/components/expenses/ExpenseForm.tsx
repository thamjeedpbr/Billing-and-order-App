"use client";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { expenseFormAction, expenseUpdateFormAction } from "@/lib/services/expenses";
import { AsyncSelect } from "@/components/ui/AsyncSelect";
import type { LookupOption } from "@/lib/lookups";
import { Alert, Button, Card, Checkbox, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";

type Opt = { id: number; name: string };
/** Saved values when editing; the pickers get their labels resolved on the server. */
export type ExpenseInitial = { id: number; docNo: string | null; expenseCategoryId: number | null; locationId: number | null; docDate: string; amount: string; taxAmount: string; paidTotal: string;
  contact: LookupOption | null; forUser: LookupOption | null; referenceNo: string | null; notes: string | null };

export function ExpenseForm({ initial, categories, locations, methods, accounts, defaultLocationId, sym, canPay }: { initial?: ExpenseInitial | null; categories: Opt[]; locations: Opt[]; methods: Opt[]; accounts: Opt[]; defaultLocationId: number | null; sym: string; canPay: boolean }) {
  const editing = !!initial;
  const [state, formAction, pending] = useActionState(editing ? expenseUpdateFormAction.bind(null, initial.id) : expenseFormAction, null);
  const router = useRouter();
  const back = editing ? `/expenses/${initial.id}` : "/expenses";
  useEffect(() => { if (state?.ok) { toast(`Expense ${state.data.docNo} ${editing ? "updated" : "saved"}`); router.push(back); } }, [state, router, editing, back]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const [amount, setAmount] = useState(initial ? String(Number(initial.amount)) : ""); const [tax, setTax] = useState(initial && Number(initial.taxAmount) ? String(Number(initial.taxAmount)) : ""); const [payNow, setPayNow] = useState(canPay && !editing);
  const paid = Number(initial?.paidTotal ?? 0);
  const total = Number(amount || 0) + Number(tax || 0);
  return (
    <form action={formAction} data-hotkey-form className="contents">
      <EditorLayout backHref={back} title={editing ? `Edit expense${initial.docNo ? ` ${initial.docNo}` : ""}` : "New expense"} subtitle="Rent, salaries, transport, electricity…" hints={[["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
        side={<>
          {editing ? (
            <SideSection title="Payment">
              <p className="text-[12px] text-ink-soft">{paid > 0 ? <>Already paid <b className="text-ink">{fmt(paid, sym)}</b>. The total can&apos;t go below that; payments stay as they are.</> : "Unpaid — pay it from the expense page after saving."}</p>
            </SideSection>
          ) : <SideSection title="Payment">
            <Checkbox name="payNow" label="Paid now" checked={payNow} onChange={(e) => setPayNow(e.target.checked)} disabled={!canPay} />
            {payNow ? <>
              <Field label="Method" required error={err?.fieldErrors?.paymentMethodId}><Select name="paymentMethodId" required>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
              <Field label="From account"><Select name="accountId"><option value="">—</option>{accounts.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
              <Field label="Payment reference"><Input name="paymentRef" /></Field>
            </> : <p className="text-[12px] text-ink-soft">Saved as unpaid — pay it later from the expense page.</p>}
          </SideSection>}
          <SideSection title="Who">
            <Field label="Paid to (supplier / vendor / customer)" error={err?.fieldErrors?.contactId}>
              <AsyncSelect source="contacts" params={{ kind: "any" }} name="contactId" defaultValue={initial?.contact ?? null} placeholder="— nobody —" searchPlaceholder="Name, mobile or code…" aria-label="Paid to" />
            </Field>
            <Field label="Expense for (staff)" hint="e.g. salary, advance, travel" error={err?.fieldErrors?.expenseForUserId}>
              <AsyncSelect source="users" name="expenseForUserId" defaultValue={initial?.forUser ?? null} placeholder="— nobody —" searchPlaceholder="Staff name…" aria-label="Expense for" />
            </Field>
          </SideSection>
        </>}
        footer={<div className="flex flex-col gap-2"><div className="flex items-end justify-between"><span className="text-[12.5px] font-semibold text-ink-soft">Total</span><span className="text-[26px] font-semibold leading-none tabular-nums text-red-700">{fmt(total, sym)}</span></div>
          <div className="grid grid-cols-5 gap-2"><LinkButton href={back} variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" disabled={pending || total <= 0} hotkey="Ctrl+S" className="col-span-3">{pending ? "Saving…" : editing ? "Save changes" : "Save expense"}</Button></div></div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
        <Card className="flex flex-col gap-3">
          <h2>Expense</h2>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Category" required error={err?.fieldErrors?.expenseCategoryId}><Select name="expenseCategoryId" defaultValue={initial?.expenseCategoryId ?? ""} required autoFocus><option value="">— pick —</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="Location" required error={err?.fieldErrors?.locationId}><Select name="locationId" defaultValue={initial?.locationId ?? defaultLocationId ?? ""} required>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Amount" required error={err?.fieldErrors?.amount}><Input name="amount" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="text-right text-[15px] font-semibold tabular-nums" /></Field>
            <Field label="Tax (if any)"><Input name="taxAmount" value={tax} onChange={(e) => setTax(e.target.value)} inputMode="decimal" className="text-right tabular-nums" /></Field>
            <Field label="Date" required><Input type="date" name="docDate" defaultValue={initial?.docDate ?? new Date().toISOString().slice(0, 10)} required /></Field>
          </div>
          <Field label="Bill / reference no."><Input name="referenceNo" defaultValue={initial?.referenceNo ?? ""} /></Field>
          <Field label="Notes"><Textarea name="notes" rows={3} placeholder="What was it for?" defaultValue={initial?.notes ?? ""} /></Field>
        </Card>
      </EditorLayout>
    </form>
  );
}
