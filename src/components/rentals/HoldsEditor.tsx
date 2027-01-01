"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createRentalHold, releaseRentalHold } from "@/app/(app)/rentals/actions";
import { Badge, Button, EmptyState, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fromLocalInput, toLocalInput } from "./util";

type Unit = { id: number; name: string; serial: string; status: string; location: string };
type Hold = { id: number; serialId: number; name: string; serial: string; startAt: string; endAt: string | null; reason: string | null; current: boolean };

export function HoldsEditor({ units, holds }: { units: Unit[]; holds: Hold[] }) {
  const tz = useTimeZone();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [serialId, setSerialId] = useState(units[0]?.id ?? 0);
  const [from, setFrom] = useState(toLocalInput(new Date())); const [to, setTo] = useState(""); const [reason, setReason] = useState("");
  return (<>
    <div className="mb-2 flex justify-end max-sm:[&>button]:!h-12 max-sm:[&>button]:w-full max-sm:[&>button]:!rounded-xl"><Button variant="primary" disabled={!units.length} onClick={() => setOpen(true)} hotkey="F2" data-hotkey="new">New hold</Button></div>
    {!holds.length ? <EmptyState title="No units on hold" hint="Put a unit on hold while it is cleaned or repaired." /> : (
      <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
        <table className="dt">
          <thead><tr><th>Unit</th><th>From</th><th>Until</th><th>Why</th><th>Now</th><th className="w-24" /></tr></thead>
          <tbody>{holds.map((h) => {
            const current = h.current;
            return (
              <tr key={h.id}>
                <td><div className="font-medium">{h.name}</div><div className="font-mono text-[11.5px] text-ink-soft">{h.serial}</div></td>
                <td className="tabular-nums text-[12.5px]">{fmtDateTime(h.startAt, tz)}</td>
                <td className="tabular-nums text-[12.5px]">{h.endAt ? fmtDateTime(h.endAt, tz) : "until released"}</td>
                <td className="text-[12.5px]">{h.reason}</td>
                <td>{current ? <Badge tone="amber">on hold</Badge> : <Badge tone="blue">planned</Badge>}</td>
                <td><Button variant="secondary" className="!h-[30px]" disabled={pending} onClick={() => start(async () => { const r = await releaseRentalHold({ id: h.id }); if (r.ok) { toast(`${h.serial} released`); router.refresh(); } else toast(r.error.message, "error"); })}>Release</Button></td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
    )}
    {open && <Modal title="Put a unit on hold" onClose={() => setOpen(false)}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); start(async () => {
        const r = await createRentalHold({ serialId, startAt: fromLocalInput(from) || null, endAt: fromLocalInput(to) || null, reason });
        if (r.ok) { toast("Unit on hold"); setOpen(false); router.refresh(); } else toast(r.error.message, "error");
      }); }}>
        <Field label="Unit"><Select value={serialId} onChange={(e) => setSerialId(Number(e.target.value))}>{units.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.serial}{u.status !== "in_stock" ? ` (${u.status.replace(/_/g, " ")})` : ""}</option>)}</Select></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="From"><Input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Until" hint="Blank = until released"><Input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
        <Field label="Why" required><Input value={reason} onChange={(e) => setReason(e.target.value)} required placeholder="e.g. sensor cleaning" /></Field>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setOpen(false)}>Back</Button><Button type="submit" disabled={pending || !reason.trim()}>{pending ? "Saving…" : "Put on hold"}</Button></div>
      </form>
    </Modal>}
  </>);
}
