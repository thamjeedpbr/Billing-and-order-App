"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { renameSerial, setSerialStatus } from "@/lib/services/serial-actions";

type Res = { ok: true; data?: unknown } | { ok: false; error: { message: string; fieldErrors?: Record<string, string[]> } };
type Open = null | "rename" | "rename2" | "status";

/**
 * One unit's hand edits (Stock › IMEI / serials, the found unit): fix a mistyped IMEI 1 / IMEI 2 (`serial.edit`), mark it
 * damaged / lost / back in stock with a reason (`product.serials.manage`; a lost unit can be written off through a
 * stock adjustment with `stock.adjust.create`).
 */
export function SerialActions({ serial, can }: {
  serial: { id: number; serialNumber: string; serial2: string | null; status: string; inShop: boolean };
  can: { rename: boolean; status: boolean; writeOff: boolean };
}) {
  const router = useRouter();
  const [open, setOpen] = useState<Open>(null);
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [num, setNum] = useState(""); const [reason, setReason] = useState("");
  const [status, setStatus] = useState<"in_stock" | "damaged" | "lost">(serial.status === "in_stock" ? "damaged" : "in_stock");
  const [writeOff, setWriteOff] = useState(false);
  const close = () => { setOpen(null); setErrors({}); setMsg(null); setReason(""); setWriteOff(false); };
  const run = (fn: () => Promise<Res>, done: string) => start(async () => {
    setErrors({}); setMsg(null);
    const r = await fn();
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); setMsg(r.error.message); return; }
    toast(done); close(); router.refresh();
  });
  const handSet = ["in_stock", "damaged", "lost"].includes(serial.status) && serial.inShop;
  const choices = (["in_stock", "damaged", "lost"] as const).filter((x) => x !== serial.status);
  return (
    <>
      {can.rename && <Button variant="secondary" onClick={() => { setNum(serial.serialNumber); setOpen("rename"); }}>Fix number</Button>}
      {can.rename && <Button variant="ghost" onClick={() => { setNum(serial.serial2 ?? ""); setOpen("rename2"); }}>{serial.serial2 ? "Fix IMEI 2" : "Add IMEI 2"}</Button>}
      {can.status && handSet && <Button variant="secondary" onClick={() => { setStatus(choices[0]!); setOpen("status"); }}>Set status</Button>}
      {(open === "rename" || open === "rename2") && (
        <Modal title={open === "rename" ? "Fix a mistyped IMEI / serial" : "IMEI 2"} onClose={close}>
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); run(() => renameSerial({ serialId: serial.id, which: open === "rename2" ? 2 : 1, number: num, reason }) as Promise<Res>, "Number changed"); }}>
            {msg && !Object.keys(errors).length && <Alert>{msg}</Alert>}
            <p className="text-[12.5px] text-ink-soft">Now: <span className="font-mono">{(open === "rename" ? serial.serialNumber : serial.serial2) ?? "—"}</span>. The new number replaces it on every bill and purchase that printed it.</p>
            <Field label={open === "rename" ? "Correct number" : "IMEI 2 (empty to clear)"} required={open === "rename"} error={errors.number}><Input autoFocus value={num} onChange={(e) => setNum(e.target.value)} className="font-mono" /></Field>
            <Field label="Why" required error={errors.reason}><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. typed 8 for 3 at receiving" /></Field>
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></div>
          </form>
        </Modal>
      )}
      {open === "status" && (
        <Modal title={`Set status · ${serial.serialNumber}`} onClose={close}>
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); run(() => setSerialStatus({ serialId: serial.id, status, reason, writeOff: status === "lost" && writeOff }) as Promise<Res>, "Status changed"); }}>
            {msg && !Object.keys(errors).length && <Alert>{msg}</Alert>}
            <Field label="Mark as" error={errors.status}>
              <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>{choices.map((c) => <option key={c} value={c}>{c === "in_stock" ? "Back in stock" : c === "damaged" ? "Damaged" : "Lost"}</option>)}</Select>
            </Field>
            <Field label="Reason" required error={errors.reason}><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="What happened" /></Field>
            {status === "lost" && can.writeOff && <Checkbox label="Also take it out of stock (posts a stock adjustment)" checked={writeOff} onChange={(e) => setWriteOff(e.target.checked)} />}
            <p className="text-[12px] text-ink-soft">{status === "lost" && writeOff ? "Stock goes down by 1 through a stock adjustment." : "Stock quantity does not change: a damaged or lost unit stays counted but can't be sold until it is back in stock or written off."}</p>
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={close}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></div>
          </form>
        </Modal>
      )}
    </>
  );
}
