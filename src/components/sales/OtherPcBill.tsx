"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { requestBillChange, takeOverSale } from "@/lib/services/conflicts-actions";

const where = (node: string) => (node === "W" ? "the website" : `PC ${node}`);

/**
 * A bill made on another PC (docs/18 §7g): only that PC changes it. Ask it (the request waits on Settings › Conflicts
 * on every PC; that PC approves), or — when that PC is lost or off for long — take the bill over and change it here.
 */
export function OtherPcBill({ id, owner, canAsk, canTakeOver }: { id: number; owner: string; canAsk: boolean; canTakeOver: boolean }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, start] = useTransition();
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  return (<>
    {confirmDialog}
    <span className="self-center text-[12px] text-ink-soft">Made on {where(owner)}</span>
    {canAsk && <Button variant="secondary" onClick={() => setOpen(true)}>Ask {where(owner)} to change it</Button>}
    {canTakeOver && <Button variant="ghost" disabled={busy} onClick={async () => {
      if (!(await ask({ title: "Take this bill over?", message: `Only for when ${where(owner)} is lost, broken or switched off for long. From now on only this PC changes the bill. If ${where(owner)} was still billing offline and changes it, both versions come to Settings › Conflicts to decide.`, confirmLabel: "Take over" }))) return;
      start(async () => { const r = await takeOverSale({ docId: id }); if (r.ok) { toast("Taken over — you can edit or cancel it here now"); router.refresh(); } else toast(r.error.message, "error"); });
    }}>Take over</Button>}
    {open && (
      <Modal title={`Ask ${where(owner)} to change this bill`} onClose={() => setOpen(false)}>
        <div className="flex flex-col gap-3">
          <p className="text-[13px]">Bills belong to the counter that made them. Say what should change — it shows on Settings › Conflicts on every PC, and someone on {where(owner)} makes the change and marks it done.</p>
          <label className="text-[12px] font-medium text-ink-soft">What should change
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. 2 kg chicken, not 3 — customer name Ravi" className="mt-1" autoFocus />
          </label>
          <div className="flex justify-end gap-1.5">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Back</Button>
            <Button type="button" disabled={busy || !note.trim()} onClick={() => start(async () => {
              const r = await requestBillChange({ docId: id, note: note.trim() });
              if (r.ok) { toast(`Asked ${where(owner)}`); setOpen(false); router.refresh(); } else toast(r.error.message, "error");
            })}>{busy ? "Sending…" : "Send request"}</Button>
          </div>
        </div>
      </Modal>
    )}
  </>);
}
