"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveContactId } from "@/app/(app)/rentals/actions";
import { Badge, Button, Checkbox, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { CONTACT_ID_LABEL, CONTACT_ID_TYPES, contactIdLabel, type ContactIdType } from "@/lib/contact-id";

export type ContactIdView = { idType: string | null; idNumber: string | null; verifiedAt: string | null; verifiedBy: string | null };

/**
 * The customer's ID (type, number, verified by / when) with an "Update ID" sheet — on the contact page and on a rental.
 * `bare` drops the title row (the rental page puts it inside its own card).
 */
export function ContactIdCard({ contactId, value, canEdit, required = false }: { contactId: number; value: ContactIdView; canEdit: boolean; required?: boolean }) {
  const tz = useTimeZone();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-1 text-[12.5px]">
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Customer ID</span>
        {value.verifiedAt ? <Badge tone="green">verified</Badge> : value.idNumber ? <Badge tone="amber">not verified</Badge> : required ? <Badge tone="red">needed</Badge> : null}
        <span className="flex-1" />
        {canEdit && <button type="button" className="text-[12px] text-accent hover:underline" onClick={() => setOpen(true)}>Update ID</button>}
      </div>
      {value.idNumber ? <div><span className="text-ink-soft">{contactIdLabel(value.idType)}</span> <span className="font-mono">{value.idNumber}</span></div> : <div className="text-ink-soft">No ID on file.</div>}
      {value.verifiedAt && <div className="text-[11.5px] text-ink-soft">Checked {fmtDate(value.verifiedAt, tz)}{value.verifiedBy ? ` by ${value.verifiedBy}` : ""}</div>}
      {open && <IdModal contactId={contactId} value={value} onClose={() => setOpen(false)} />}
    </div>
  );
}

function IdModal({ contactId, value, onClose }: { contactId: number; value: ContactIdView; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [type, setType] = useState<string>(value.idType ?? CONTACT_ID_TYPES[0]);
  const [number, setNumber] = useState(value.idNumber ?? "");
  const [verified, setVerified] = useState(!!value.verifiedAt);
  const save = () => start(async () => {
    const r = await saveContactId({ contactId, idType: number.trim() ? (type as ContactIdType) : null, idNumber: number.trim() || null, verified: verified && !!number.trim() });
    if (r.ok) { toast("ID saved"); onClose(); router.refresh(); } else toast(r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat()[0] ?? r.error.message : r.error.message, "error");
  });
  return (
    <Modal title="Customer ID" onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div className="grid grid-cols-[170px_1fr] gap-2">
          <Field label="ID type"><Select value={type} onChange={(e) => setType(e.target.value)}>{CONTACT_ID_TYPES.map((t) => <option key={t} value={t}>{CONTACT_ID_LABEL[t]}</option>)}</Select></Field>
          <Field label="ID number"><Input value={number} onChange={(e) => { setNumber(e.target.value); if ((value.idNumber ?? "") !== e.target.value) setVerified(false); }} autoFocus /></Field>
        </div>
        <Checkbox label="I have seen the ID — mark it verified" checked={verified} onChange={(e) => setVerified(e.target.checked)} disabled={!number.trim()} />
        <p className="text-[12px] text-ink-soft">Keep a photo of the ID under ID proof &amp; photos. Changing the number clears the verified mark.</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Back</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></div>
      </form>
    </Modal>
  );
}
