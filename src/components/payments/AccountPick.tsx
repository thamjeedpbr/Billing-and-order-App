"use client";
import { useEffect } from "react";
import { Field, Select } from "@/components/ui";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "./CollectPaymentModal";

export type MethodLite = Pick<PaymentMethodOption, "id" | "name"> & Partial<Pick<PaymentMethodOption, "kind" | "code" | "defaultAccountId" | "accountTypeId">>;

/** The account a method's money lands in when none is picked: its default, else the first account that fits it. */
export function accountFor(method: MethodLite | undefined, accounts: PaymentAccountOption[]): number | null {
  if (!method || method.kind === "credit") return null;
  if (method.defaultAccountId) return method.defaultAccountId;
  return getAccountsForMethod({ ...method, kind: method.kind ?? "" }, accounts)[0]?.id ?? null;
}

/**
 * "Into account" for money in / out of a module dialog. Hidden when the method has its own default account (Cash →
 * Cash drawer); otherwise the fitting accounts come first and one must be picked — the server refuses money with no
 * account (sale-post paymentMethodsFor), so it never lands in "no account picked".
 */
export function AccountPick({ methods, accounts, methodId, value, onChange, label = "Into account", error }: {
  methods: MethodLite[]; accounts: PaymentAccountOption[]; methodId: number | null; value: number | null; onChange: (v: number | null) => void; label?: string; error?: string;
}) {
  const m = methods.find((x) => x.id === methodId);
  const needed = !!m && m.kind !== "credit" && !m.defaultAccountId;
  // a new method: pre-pick the account that fits it (or clear a pick that belonged to the last one)
  useEffect(() => { onChange(needed ? accountFor(m, accounts) : null); }, [methodId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!needed) return null;
  const fit = getAccountsForMethod({ ...m, kind: m.kind ?? "" }, accounts);
  const rest = accounts.filter((a) => !fit.some((f) => f.id === a.id));
  return (
    <Field label={label} error={error ? [error] : undefined}>
      <Select value={value ?? ""} required onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)} aria-label={label}>
        <option value="">Pick an account</option>
        {fit.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        {rest.length > 0 && fit.length > 0 && <option disabled>──────────</option>}
        {rest.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </Select>
    </Field>
  );
}
