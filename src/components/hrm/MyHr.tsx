"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { askLeave, cancelMyLeave, previewMyLeave } from "@/lib/services/my-hr-actions";
import { Alert, Button, Checkbox, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";

type LeaveType = { id: number; name: string; paid: boolean; limited: boolean };
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** docs/32 H4 — My HR › Ask for leave (F2): a request for themselves that waits for a manager. */
export function AskLeaveButton({ types, today }: { types: LeaveType[]; today: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "F2" && !document.querySelector("[role=dialog]")) { e.preventDefault(); setOpen(true); } };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, []);
  return <>
    <Button onClick={() => setOpen(true)} hotkey="F2" disabled={!types.length}>Ask for leave</Button>
    {open && <AskLeaveModal types={types} today={today} onClose={() => setOpen(false)} />}
  </>;
}

function AskLeaveModal({ types, today, onClose }: { types: LeaveType[]; today: string; onClose: () => void }) {
  const router = useRouter();
  const [f, setF] = useState({ leaveTypeId: types[0] ? String(types[0].id) : "", fromDay: today, toDay: today, halfDay: false });
  const [preview, setPrev] = useState<Awaited<ReturnType<typeof previewMyLeave>>>(null);
  const [pending, start] = useTransition();
  const [err, setErr] = useState<{ message: string; fieldErrors?: Record<string, string[]> } | null>(null);
  const fe = (k: string) => err?.fieldErrors?.[k];
  const set = (k: keyof typeof f, v: string | boolean) => setF((x) => ({ ...x, [k]: v, ...(k === "fromDay" && typeof v === "string" && x.toDay < v ? { toDay: v } : {}) }));
  const type = types.find((t) => String(t.id) === f.leaveTypeId);
  const one = f.fromDay === f.toDay;
  const ready = !(!f.leaveTypeId || !f.fromDay || !f.toDay);
  // nothing to preview until the form is filled in (derived, not reset from the effect)
  const prev = ready ? preview : null;
  useEffect(() => {
    if (!ready) return;
    let live = true;
    previewMyLeave({ leaveTypeId: Number(f.leaveTypeId), fromDay: f.fromDay, toDay: f.toDay, halfDay: f.halfDay && one }).then((p) => { if (live) setPrev(p); }, () => {});
    return () => { live = false; };
  }, [f.leaveTypeId, f.fromDay, f.toDay, f.halfDay, one]);
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    start(async () => {
      const r = await askLeave({ ...f, halfDay: f.halfDay && one, reason: String(fd.get("reason") ?? "") } as never);
      if (r.ok) { toast(`Asked for ${plural(r.data.days, "day")} — waiting for your manager`); onClose(); router.refresh(); } else setErr(r.error);
    });
  }
  const over = prev?.after != null && prev.after < 0;
  return (
    <Modal title="Ask for leave" onClose={onClose} width="w-[460px]">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <Field label="Leave" error={fe("leaveTypeId")}>
          <Select value={f.leaveTypeId} onChange={(e) => set("leaveTypeId", e.target.value)} autoFocus>{types.map((t) => <option key={t.id} value={t.id}>{t.name}{t.paid ? "" : " (unpaid)"}</option>)}</Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="From" error={fe("fromDay")}><Input type="date" value={f.fromDay} onChange={(e) => set("fromDay", e.target.value)} /></Field>
          <Field label="To" error={fe("toDay")}><Input type="date" value={f.toDay} min={f.fromDay} onChange={(e) => set("toDay", e.target.value)} /></Field>
        </div>
        {one && <Checkbox label="Half day" checked={f.halfDay} onChange={(e) => set("halfDay", e.target.checked)} />}
        {prev && (
          <div className="rounded-lg border border-line-soft bg-well px-3 py-2 text-[13px]">
            <div><b>{plural(prev.days, "working day")}</b> <span className="text-ink-soft">(days off and holidays skipped)</span></div>
            {type?.limited && prev.left != null && (
              <div className={`mt-1 flex justify-between ${over ? "font-semibold text-stop" : ""}`}><span>{type.name} {f.fromDay.slice(0, 4)}</span><span>{prev.left} left → {prev.after} after{prev.pending ? ` (${prev.pending} waiting)` : ""}</span></div>
            )}
          </div>
        )}
        <Field label="Reason"><Input name="reason" placeholder="optional — e.g. family wedding" /></Field>
        <p className="text-[12px] text-ink-soft">Your manager approves it on the Leave page. You can take it back while it waits.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={pending || over}>{pending ? "Sending…" : prev ? `Ask for ${plural(prev.days, "day")}` : "Ask"}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Take back a request that is still waiting. */
export function TakeBackLeave({ id, label }: { id: number; label: string }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [pending, start] = useTransition();
  const go = async () => {
    if (!(await ask({ title: "Take back this request?", message: label, confirmLabel: "Take it back", danger: true }))) return;
    start(async () => {
      const r = await cancelMyLeave({ id });
      if (r.ok) { toast("Request taken back"); router.refresh(); } else toast(r.error.message, "error");
    });
  };
  return <>
    <button className="rounded px-2 py-1 text-[12px] font-semibold text-accent-2 hover:bg-sel" disabled={pending} onClick={go}>Take back</button>
    {confirmDialog}
  </>;
}
