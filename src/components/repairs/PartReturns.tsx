"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { RepairJobView } from "@/lib/services/repair";
import { removeLineAction, takeBackPartAction } from "@/app/(app)/repairs/actions";
import { Alert, Button, Card, Choice, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";

/** modules/repair.md §Taking a fitted part back: the old part of an earlier job, and a faulty part taken off this one. */

type OldPart = RepairJobView["oldParts"][number];
type Condition = "good" | "defective";

function ConditionPick({ value, onChange }: { value: Condition; onChange: (v: Condition) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-2 gap-1.5"><Choice on={value === "good"} onClick={() => onChange("good")}>Good — back to stock</Choice><Choice on={value === "defective"} onClick={() => onChange("defective")}>Defective — write off</Choice></div>
      <p className="text-[12.5px] text-ink-soft">{value === "good" ? "It is added to stock again and can be used or sold." : "It is recorded in Stock adjustments and written off, so it is never used again."}</p>
    </div>
  );
}

function TakeBackModal({ jobId, part, onClose }: { jobId: number; part: OldPart; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition(); const [err, setErr] = useState<string | null>(null);
  const [condition, setCondition] = useState<Condition>("defective"); const [qty, setQty] = useState(String(part.left)); const [serial, setSerial] = useState(part.serials.length === 1 ? part.serials[0]! : ""); const [note, setNote] = useState("");
  const save = () => start(async () => {
    setErr(null);
    const r = await takeBackPartAction({ jobId, lineId: part.lineId, quantity: part.serialised ? 1 : qty, serial: part.serialised ? serial : null, condition, note: note.trim() || null });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(r.data.writeOff ? `Written off as defective (${r.data.writeOff})` : `Back in stock (${r.data.stockIn})`); onClose(); router.refresh();
  });
  return (
    <Modal title={`Take back — ${part.name}`} onClose={onClose} width="w-[520px]">
      <form className="flex flex-col gap-3 text-[14px]" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <p className="text-[13px] text-ink-soft">Fitted on job {part.jobNo}. The old bill and its money are not changed.</p>
        {part.serialised
          ? <Field label="Serial number / IMEI" required><Select value={serial} onChange={(e) => setSerial(e.target.value)}><option value="">— pick —</option>{part.serials.map((n) => <option key={n} value={n}>{n}</option>)}</Select></Field>
          : part.left > 1 && <Field label="Quantity" required><Input type="number" min="0" max={part.left} step="any" value={qty} onChange={(e) => setQty(e.target.value)} /></Field>}
        <ConditionPick value={condition} onChange={setCondition} />
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What is wrong with it" autoFocus /></Field>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" disabled={pending || (part.serialised && !serial)}>{pending ? "Saving…" : "Take back"}</Button></div>
      </form>
    </Modal>
  );
}

/** Parts fitted on earlier jobs of this item: take one back, then add the new one with + Part. */
export function OldPartsCard({ v, canTake }: { v: RepairJobView; canTake: boolean }) {
  const [taking, setTaking] = useState<OldPart | null>(null);
  // a delivered job with no warranty claim keeps the card out of the way
  if (!v.oldParts.length || (!v.job.isWarranty && !v.claims.length)) return null;
  return (
    <Card>
      <h2 className="mb-1 text-[15px] font-semibold">Parts fitted before</h2>
      <ul className="flex flex-col divide-y divide-line-soft text-[13.5px]">
        {v.oldParts.map((p) => (
          <li key={p.lineId} className="flex items-start gap-2 py-1.5">
            <div className="min-w-0 flex-1">
              <div>{p.name} <span className="text-[12px] text-ink-soft">job {p.jobNo}</span></div>
              {p.serials.length > 0 && <div className="break-all font-mono text-[11.5px] text-ink-soft">{p.serials.join(", ")}</div>}
              {p.taken.map((t, i) => <div key={i} className="text-[12px] text-ink-soft">Taken back {t.quantity}{t.serials.length ? ` (${t.serials.join(", ")})` : ""} · {t.note}{t.docNo ? ` · ${t.docNo}` : ""}</div>)}
            </div>
            {canTake && p.left > 0 && <Button variant="secondary" className="!h-7 shrink-0" onClick={() => setTaking(p)}>Take back</Button>}
          </li>
        ))}
      </ul>
      {taking && <TakeBackModal jobId={v.job.id} part={taking} onClose={() => setTaking(null)} />}
    </Card>
  );
}

/** Remove a stock part from an open job: unused, or faulty (written off). */
export function RemovePartModal({ jobId, line, needReason, onClose }: { jobId: number; line: RepairJobView["lines"][number]; needReason: boolean; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition(); const [err, setErr] = useState<string | null>(null);
  const [condition, setCondition] = useState<Condition>("good"); const [reason, setReason] = useState("");
  const save = () => start(async () => {
    setErr(null);
    const r = await removeLineAction({ jobId, lineId: line.lineId, reason: reason.trim() || null, defective: condition === "defective" });
    if (!r.ok) { setErr(r.error.message); return; }
    toast(r.data.writeOff ? `Removed and written off (${r.data.writeOff})` : "Line removed"); onClose(); router.refresh();
  });
  return (
    <Modal title={`Remove — ${line.name}`} onClose={onClose} width="w-[520px]">
      <form className="flex flex-col gap-3 text-[14px]" onSubmit={(e) => { e.preventDefault(); save(); }}>
        {line.serials.length > 0 && <div className="break-all font-mono text-[12px] text-ink-soft">{line.serials.join(", ")}</div>}
        <ConditionPick value={condition} onChange={setCondition} />
        <Field label={needReason ? "Why is it removed?" : "Note"} required={needReason}><Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" variant="danger" disabled={pending || (needReason && !reason.trim())}>{pending ? "Removing…" : "Remove part"}</Button></div>
      </form>
    </Modal>
  );
}
