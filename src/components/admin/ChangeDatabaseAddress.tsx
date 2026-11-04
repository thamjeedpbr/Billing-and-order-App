"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { changeDatabaseAddress } from "@/lib/services/platform";
import { DatabaseHelpPanel, TestConnectionButton } from "./DatabaseHelpPanel";

/**
 * Super admin › business › Data: a new address for the business's own database (the server moved, the password
 * changed, a pooler was added). Only an address that reaches this same business's data is accepted.
 */
export function ChangeDatabaseAddress({ businessId }: { businessId: number }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const save = async (fd: FormData) => {
    if (!(await ask({ title: "Use the new address?", message: "The business's screens connect to the new address from the next page they open. It's checked first: it must reach this business's own data.", confirmLabel: "Change address", danger: false }))) return;
    setBusy(true); setErr({});
    const r = await changeDatabaseAddress({ businessId, databaseUrl: fd.get("databaseUrl"), directUrl: fd.get("directUrl") || null });
    setBusy(false);
    if (!r.ok) { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    toast(`Address changed — now ${r.data.host}`); setOpen(false); router.refresh();
  };
  if (!open) return <div><Button type="button" variant="ghost" onClick={() => setOpen(true)}>Change database address</Button></div>;
  return (
    <>
    <form action={save} className="flex flex-col gap-2 rounded-md border border-line p-3">
      <div className="text-[12.5px] font-semibold">Change database address</div>
      <div><DatabaseHelpPanel /></div>
      <Field label="New PostgreSQL address" error={err.databaseUrl}><Input name="databaseUrl" className="font-mono" autoComplete="off" spellCheck={false} required /></Field>
      <Field label="Direct address (optional)" hint="If the address above is a pooler — used for updates" error={err.directUrl}><Input name="directUrl" className="font-mono" autoComplete="off" spellCheck={false} /></Field>
      <div className="flex gap-2"><Button type="submit" disabled={busy}>{busy ? "Checking…" : "Change address"}</Button><TestConnectionButton businessId={businessId} existing /><Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button></div>
    </form>
    {confirmDialog}
    </>
  );
}
