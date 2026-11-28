"use client";
import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { doneStaffReminder, removeStaffReminder, saveStaffReminder } from "@/lib/services/hrm-actions";
import { Alert, Badge, Button, Field, Input, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { dueWords, SEVERITY_TONE, type AlertLike } from "@/lib/hrm-labels";

export type AlertRow = AlertLike & { refId: number; userId: number | null; name: string | null; title: string; detail: string | null; dueOn: string | null };
export type ReminderRow = { id: number; userId: number | null; title: string; dueOn: string; remindDays: number; repeatMonths: number | null; notes: string | null };

const KIND_LABEL: Record<AlertRow["kind"], string> = { document: "Paper", missing: "Paper", contract: "Contract", probation: "Probation", reminder: "Reminder", entitlement: "Benefit", cover: "Insurance" };

/** docs/32 §6 — the one list of staff dates: what it is, who, when, and the action that fits. */
export function AlertList({ alerts, reminders, canManage, showName = true, empty }: { alerts: AlertRow[]; reminders: ReminderRow[]; canManage: boolean; showName?: boolean; empty?: string }) {
  const tz = useTimeZone();
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [, start] = useTransition();
  const [edit, setEdit] = useState<ReminderRow | null>(null);
  const done = (a: AlertRow) => start(async () => {
    const r = await doneStaffReminder({ id: a.refId, userId: a.userId });
    if (r.ok) { toast(r.data.nextDueOn ? `Done — next one ${fmtDate(r.data.nextDueOn, tz)}` : "Done"); router.refresh(); } else toast(r.error.message, "error");
  });
  const remove = async (a: AlertRow) => {
    if (!(await ask({ title: "Remove this reminder?", message: a.title, confirmLabel: "Remove reminder", danger: true }))) return;
    start(async () => {
      const r = await removeStaffReminder({ id: a.refId });
      if (r.ok) { toast("Reminder removed"); router.refresh(); } else toast(r.error.message, "error");
    });
  };
  if (!alerts.length) return <p className="py-3 text-[13px] text-ink-soft">{empty ?? "Nothing coming up."}</p>;
  return (
    <>
      <ul className="divide-y divide-line-soft">
        {alerts.map((a) => (
          <li key={`${a.kind}${a.refId}${a.userId}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-[13px]">
            <Badge tone={SEVERITY_TONE[a.severity]}>{dueWords(a)}</Badge>
            <span className="min-w-0 flex-1">
              <span className="font-medium">{a.title}</span>
              {(a.kind === "document" || a.kind === "cover") && a.detail && <span className="ml-1 font-mono text-[12px] text-ink-soft">{a.detail}</span>}
              {showName && a.name && <> · {a.userId ? <Link href={`/staff/${a.userId}`} className="text-brand hover:underline">{a.name}</Link> : a.name}</>}
              <span className="ml-1 text-[11.5px] text-ink-soft">{KIND_LABEL[a.kind]}{a.dueOn ? ` · ${fmtDate(a.dueOn, tz)}` : ""}</span>
            </span>
            <span className="whitespace-nowrap">
              {a.kind === "reminder" && canManage && <>
                <button className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" onClick={() => done(a)}>Done</button>
                <button className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" onClick={() => { const r = reminders.find((x) => x.id === a.refId); if (r) setEdit(r); }}>Edit</button>
                <button className="rounded px-2 py-1 text-[12px] font-semibold text-accent-2 hover:bg-sel" onClick={() => remove(a)}>Remove</button>
              </>}
              {a.kind !== "reminder" && a.userId && showName && <Link href={`/staff/${a.userId}`} className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel">{a.kind === "document" || a.kind === "cover" ? "Renew" : a.kind === "missing" ? "Add" : a.kind === "entitlement" ? "Give" : "Open"}</Link>}
            </span>
          </li>
        ))}
      </ul>
      {confirmDialog}
      {edit && <ReminderModal reminder={edit} staff={[]} fixedUserId={edit.userId} onClose={() => setEdit(null)} />}
    </>
  );
}

export function AddReminderButton({ staff, fixedUserId }: { staff: Array<{ id: number; name: string }>; fixedUserId?: number | null }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="secondary" onClick={() => setOpen(true)}>Add reminder</Button>
    {open && <ReminderModal staff={staff} fixedUserId={fixedUserId} onClose={() => setOpen(false)} />}
  </>;
}

function ReminderModal({ reminder, staff, fixedUserId, onClose }: { reminder?: ReminderRow; staff: Array<{ id: number; name: string }>; fixedUserId?: number | null; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<{ message: string; fieldErrors?: Record<string, string[]> } | null>(null);
  const fe = (k: string) => err?.fieldErrors?.[k];
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    start(async () => {
      const r = await saveStaffReminder({ id: reminder?.id ?? null, userId: fixedUserId !== undefined ? fixedUserId : g("userId"), title: g("title"), dueOn: g("dueOn"), remindDays: g("remindDays"), repeatMonths: g("repeatMonths"), notes: g("notes") } as never);
      if (r.ok) { toast(reminder ? "Reminder saved" : "Reminder added"); onClose(); router.refresh(); } else setErr(r.error);
    });
  }
  return (
    <Modal title={reminder ? "Edit reminder" : "Add reminder"} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <Field label="Remind me to" required error={fe("title")}><Input name="title" defaultValue={reminder?.title ?? ""} placeholder="Medical test, salary review, return the company phone…" autoFocus /></Field>
        {fixedUserId === undefined && (
          <Field label="About" hint="Leave blank for a reminder not about one person">
            <Select name="userId" defaultValue=""><option value="">—</option>{staff.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>
          </Field>
        )}
        <div className="grid grid-cols-3 gap-3">
          <Field label="Due on" required error={fe("dueOn")}><Input type="date" name="dueOn" defaultValue={reminder?.dueOn ?? ""} /></Field>
          <Field label="Show days before" error={fe("remindDays")}><Input type="number" min={0} max={365} name="remindDays" defaultValue={reminder?.remindDays ?? 7} /></Field>
          <Field label="Repeat" error={fe("repeatMonths")}>
            <Select name="repeatMonths" defaultValue={reminder?.repeatMonths ?? ""}><option value="">Once</option><option value="1">Every month</option><option value="3">Every 3 months</option><option value="6">Every 6 months</option><option value="12">Every year</option><option value="24">Every 2 years</option></Select>
          </Field>
        </div>
        <Field label="Notes"><Textarea name="notes" rows={2} defaultValue={reminder?.notes ?? ""} /></Field>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></div>
      </form>
    </Modal>
  );
}
