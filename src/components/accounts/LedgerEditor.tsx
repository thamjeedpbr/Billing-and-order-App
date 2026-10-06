"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/Modal";
import { Button, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { CUSTOM_GROUPS } from "@/lib/accounts/chart";
import { deleteLedger, saveLedger } from "@/lib/services/accounts";

export type EditableLedger = { id: number; name: string; groupKey: string; openingBalance: string; openingDc: "dr" | "cr"; note: string | null };

/** New / edit chart ledger (capital, drawings, loans, fixed assets, other income…) with its opening balance. */
export function LedgerEditor({ ledger, label = "+ New ledger", variant = "primary" }: { ledger?: EditableLedger; label?: string; variant?: "primary" | "link" }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const save = async (fd: FormData) => {
    setBusy(true); setErr({});
    const res = await saveLedger({ id: ledger?.id ?? null, name: fd.get("name"), groupKey: fd.get("groupKey"), openingBalance: fd.get("openingBalance"), openingDc: fd.get("openingDc"), note: fd.get("note") || null });
    setBusy(false);
    if (!res.ok) { setErr(res.error.fieldErrors ?? {}); toast(res.error.message, "error"); return; }
    toast(ledger ? "Ledger saved" : "Ledger created"); setOpen(false); router.refresh();
  };
  const remove = async () => {
    if (!ledger) return;
    setBusy(true); const res = await deleteLedger({ id: ledger.id }); setBusy(false);
    if (!res.ok) { toast(res.error.message, "error"); return; }
    toast("Ledger deleted"); setOpen(false); router.refresh();
  };
  return (
    <>
      {variant === "link"
        ? <button type="button" onClick={() => setOpen(true)} className="text-[11.5px] font-medium text-brand hover:underline">{label}</button>
        : <Button type="button" onClick={() => setOpen(true)}>{label}</Button>}
      {open && (
        <Modal title={ledger ? `Edit ${ledger.name}` : "New ledger"} onClose={() => setOpen(false)}>
          <form action={save} className="flex flex-col gap-3">
            <Field label="Name" required error={err.name}><Input name="name" defaultValue={ledger?.name ?? ""} required autoFocus placeholder="e.g. Capital — Owner, Bank loan, Shop furniture" /></Field>
            <Field label="Group" required error={err.groupKey}>
              <Select name="groupKey" defaultValue={ledger?.groupKey ?? "capital"}>{CUSTOM_GROUPS.map((g) => <option key={g.key} value={g.key}>{g.name}</option>)}</Select>
            </Field>
            <div className="grid grid-cols-[1fr_90px] gap-2">
              <Field label="Opening balance" error={err.openingBalance}><Input name="openingBalance" defaultValue={ledger ? String(Number(ledger.openingBalance)) : "0"} inputMode="decimal" /></Field>
              <Field label="Dr / Cr"><Select name="openingDc" defaultValue={ledger?.openingDc ?? "cr"}><option value="dr">Dr</option><option value="cr">Cr</option></Select></Field>
            </div>
            <Field label="Note"><Input name="note" defaultValue={ledger?.note ?? ""} /></Field>
            <p className="text-[11.5px] text-ink-soft">Customers, suppliers, cash / bank accounts and expense heads are ledgers already — their opening balances are set on their own screens.</p>
            <div className="flex justify-between gap-2">
              {ledger ? <Button type="button" variant="ghost" onClick={() => void remove()} disabled={busy} className="text-red-700">Delete</Button> : <span />}
              <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
