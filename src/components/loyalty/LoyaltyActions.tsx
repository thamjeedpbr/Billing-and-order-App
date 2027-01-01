"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmtPts } from "@/lib/loyalty-config";
import { adjustLoyaltyAction, setLoyaltyMemberAction } from "@/app/(app)/loyalty/actions";

/** Customer › Loyalty: Add points / Deduct points (reason required), and enrol for a members-only programme. */
export function LoyaltyActions({ contactId, name, balance, membersOnly, member }: { contactId: number; name: string; balance: string; membersOnly: boolean; member: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState<null | "add" | "deduct">(null);
  const [pts, setPts] = useState(""), [note, setNote] = useState("");
  const [err, setErr] = useState<Record<string, string[]>>({});
  const [pending, start] = useTransition();
  const close = () => { setOpen(null); setPts(""); setNote(""); setErr({}); };
  const save = () => start(async () => {
    const r = await adjustLoyaltyAction({ contactId, direction: open!, points: Number(pts) || 0, note });
    if (r.ok) { toast(`${open === "add" ? "Added" : "Deducted"} ${fmtPts(pts)} points · balance ${fmtPts(r.data.balance)}`); close(); router.refresh(); }
    else { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); }
  });
  const enrol = () => start(async () => {
    const r = await setLoyaltyMemberAction({ contactId, member: !member });
    if (r.ok) { toast(member ? "Removed from the programme" : "Enrolled — earns points from the next bill"); router.refresh(); } else toast(r.error.message, "error");
  });
  return (
    <>
      {membersOnly && <Button type="button" variant="secondary" disabled={pending} onClick={enrol}>{member ? "Remove membership" : "Enrol as member"}</Button>}
      <Button type="button" variant="secondary" onClick={() => setOpen("add")}>Add points</Button>
      <Button type="button" variant="secondary" disabled={Number(balance) <= 0} onClick={() => setOpen("deduct")}>Deduct points</Button>
      {open && (
        <Modal title={open === "add" ? `Add points for ${name}` : `Deduct points from ${name}`} onClose={close} width="w-[400px]">
          <div className="flex flex-col gap-2.5">
            <p className="text-[13px] text-ink-soft">Points now: <b className="text-ink">{fmtPts(balance)}</b></p>
            <Field label="Points" required error={err.points}><Input type="number" inputMode="decimal" min={0} step="any" value={pts} onChange={(e) => setPts(e.target.value)} autoFocus /></Field>
            <Field label="Why" required error={err.note} hint="Shows in the customer's points history"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={open === "add" ? "Birthday bonus" : "Correction"} maxLength={200} /></Field>
            {pts && Number(pts) > 0 && <p className="rounded-md bg-zebra px-2.5 py-1.5 text-[12.5px]">Balance after: <b>{fmtPts(Number(balance) + (open === "add" ? 1 : -1) * Number(pts))}</b></p>}
            <div className="flex justify-end gap-2 pt-1"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="button" disabled={pending} onClick={save}>{open === "add" ? "Add points" : "Deduct points"}</Button></div>
          </div>
        </Modal>
      )}
    </>
  );
}
