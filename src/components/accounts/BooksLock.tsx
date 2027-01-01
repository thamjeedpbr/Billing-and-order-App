"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/Modal";
import { Button, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { setBooksLock } from "@/lib/services/accounts";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";

/**
 * Lock books up to a date: once a month or a GST return is closed, nothing dated on or before it can be billed back,
 * cancelled, edited or deleted (period-lock.ts). Reopening is the same switch, and both are in the audit log.
 */
export function BooksLock({ until }: { until: string | null }) {
  const tz = useTimeZone();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = async (value: string | null) => {
    setBusy(true); const res = await setBooksLock({ until: value }); setBusy(false);
    if (!res.ok) { toast(res.error.message, "error"); return; }
    toast(value ? `Books locked up to ${fmtDate(value, tz)}` : "Books unlocked"); setOpen(false); router.refresh();
  };
  return (
    <>
      <Button type="button" variant="ghost" onClick={() => setOpen(true)}>{until ? `🔒 Locked to ${fmtDate(until, tz)}` : "Lock books"}</Button>
      {open && (
        <Modal title="Lock books" onClose={() => setOpen(false)}>
          <form action={(fd) => void save(String(fd.get("until") || "") || null)} className="flex flex-col gap-3">
            <Field label="Locked up to (inclusive)"><Input type="date" name="until" defaultValue={until ?? ""} required autoFocus /></Field>
            <p className="text-[11.5px] text-ink-soft">Bills, returns, payments, expenses, vouchers and journals dated on or before this day can no longer be added, cancelled or edited, and opening balances can&apos;t be changed. Lock a month after you have filed its GST return or closed its accounts.</p>
            <div className="flex justify-between gap-2">
              {until ? <Button type="button" variant="ghost" onClick={() => void save(null)} disabled={busy} className="text-red-700">Unlock</Button> : <span />}
              <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Lock"}</Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
