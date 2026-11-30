"use client";
import { Fragment, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { bookLeave, previewLeave, decideLeave, cancelLeave, setLeaveBalance } from "@/lib/services/attendance-actions";
import type { LeaveBalance, LeaveRequestRow } from "@/lib/services/attendance";
import { Alert, Badge, Button, Checkbox, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { WeekOffButton } from "./AttendanceGrid";

/** docs/32 H3 — Leave (docs/mockups/hrm-attendance-leave.html §2–3): requests with Approve / Reject / Cancel, Book leave, balances. */

export type LeaveOptions = { people: Array<{ id: number; name: string }>; types: Array<{ id: number; name: string; paid: boolean; limited: boolean }> };
const STATUS: Record<LeaveRequestRow["status"], { label: string; tone: "amber" | "blue" | "neutral" | "red" }> = {
  pending: { label: "waiting", tone: "amber" }, approved: { label: "approved", tone: "blue" }, rejected: { label: "rejected", tone: "neutral" }, cancelled: { label: "cancelled", tone: "neutral" },
};
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function dates(r: { fromDay: string; toDay: string; halfDay?: boolean }, tz: string | null | undefined) {
  if (r.fromDay === r.toDay) return `${fmtDate(r.fromDay, tz)}${r.halfDay ? " (half)" : ""}`;
  return `${fmtDate(r.fromDay, tz)} – ${fmtDate(r.toDay, tz)}`;
}

export function LeaveRequests({ rows, canEdit, showName = true }: { rows: LeaveRequestRow[]; canEdit: boolean; showName?: boolean }) {
  const tz = useTimeZone();
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [busy, start] = useTransition();
  const act = async (r: LeaveRequestRow, what: "approve" | "reject" | "cancel") => {
    if (what !== "approve" && !(await ask({
      title: what === "reject" ? "Reject this leave?" : "Cancel this leave?",
      message: what === "cancel" && r.status === "approved" ? `${r.name}'s ${r.typeName.toLowerCase()} days go back to ordinary working days and the ${plural(r.days, "day")} return to their balance.` : `${r.name} — ${r.typeName}, ${dates(r, tz)}.`,
      confirmLabel: what === "reject" ? "Reject leave" : "Cancel leave",
    }))) return;
    start(async () => {
      const res = what === "cancel" ? await cancelLeave({ id: r.id }) : await decideLeave({ id: r.id, decision: what === "approve" ? "approved" : "rejected", note: "" } as never);
      if (res.ok) { toast(what === "approve" ? `Approved — ${r.name} is on leave in Attendance` : what === "reject" ? "Leave rejected" : "Leave cancelled"); router.refresh(); }
      else toast(res.error.message, "error");
    });
  };
  if (!rows.length) return <p className="p-4 text-[13px] text-ink-soft">No leave here.</p>;
  return (
    <div className="overflow-x-auto">{confirmDialog}<table className="dt">
      <thead><tr>{showName && <th>Staff member</th>}<th>Leave</th><th>Dates</th><th className="text-right">Days</th><th>Reason</th><th>Status</th><th /></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.id}>
          {showName && <td><a href={`/staff/${r.userId}`} className="font-medium hover:underline">{r.name}</a></td>}
          <td>{r.typeName}{!r.paid && <span className="text-ink-soft"> · unpaid</span>}</td>
          <td className="whitespace-nowrap">{dates(r, tz)}</td>
          <td className="text-right tabular-nums">{r.days}</td>
          <td className="max-w-[220px] truncate text-ink-soft" title={r.reason ?? undefined}>{r.reason ?? ""}</td>
          <td><Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>{r.decidedByName && r.status !== "pending" && <div className="text-[11px] text-ink-soft">by {r.decidedByName}</div>}</td>
          <td className="whitespace-nowrap text-right">{canEdit && <>
            {r.status === "pending" && <><button type="button" disabled={busy} onClick={() => act(r, "approve")} className="rounded px-1.5 py-1 text-[12.5px] font-semibold text-accent hover:bg-brand-soft">Approve</button>
              <button type="button" disabled={busy} onClick={() => act(r, "reject")} className="rounded px-1.5 py-1 text-[12.5px] font-semibold text-ink-soft hover:bg-zebra">Reject</button></>}
            {(r.status === "pending" || r.status === "approved") && <button type="button" disabled={busy} onClick={() => act(r, "cancel")} className="rounded px-1.5 py-1 text-[12.5px] font-semibold text-ink-soft hover:bg-zebra">Cancel</button>}
          </>}</td>
        </tr>
      ))}</tbody>
    </table></div>
  );
}

/** Book leave: person, type, dates, half day, reason, Approve now (ticked). Shows working days and the balance. */
export function BookLeaveButton({ opts, userId, today, label = "Book leave", small }: { opts: LeaveOptions; userId?: number; today: string; label?: string; small?: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (small) return;
    const k = (e: KeyboardEvent) => { if (e.key === "F2" && !document.querySelector("[role=dialog]")) { e.preventDefault(); setOpen(true); } };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, [small]);
  return <>
    <Button type="button" variant={small ? "secondary" : "primary"} className={small ? "!h-7 !px-2 !text-[12.5px]" : ""} hotkey={small ? undefined : "F2"} onClick={() => setOpen(true)}>{label}</Button>
    {open && <BookLeaveModal opts={opts} userId={userId} today={today} onClose={() => setOpen(false)} />}
  </>;
}

function BookLeaveModal({ opts, userId, today, onClose }: { opts: LeaveOptions; userId?: number; today: string; onClose: () => void }) {
  const router = useRouter();
  const [f, setF] = useState({ userId: userId ? String(userId) : "", leaveTypeId: opts.types[0] ? String(opts.types[0].id) : "", fromDay: today, toDay: today, halfDay: false, approve: true });
  const [preview, setPrev] = useState<Awaited<ReturnType<typeof previewLeave>>>(null);
  const [pending, start] = useTransition();
  const [err, setErr] = useState<{ message: string; fieldErrors?: Record<string, string[]> } | null>(null);
  const fe = (k: string) => err?.fieldErrors?.[k];
  const set = (k: keyof typeof f, v: string | boolean) => setF((x) => ({ ...x, [k]: v, ...(k === "fromDay" && typeof v === "string" && x.toDay < v ? { toDay: v } : {}) }));
  const type = opts.types.find((t) => String(t.id) === f.leaveTypeId);
  const one = f.fromDay === f.toDay;
  const ready = !(!f.userId || !f.leaveTypeId || !f.fromDay || !f.toDay);
  // nothing to preview until the form is filled in (derived, not reset from the effect)
  const prev = ready ? preview : null;
  useEffect(() => {
    if (!ready) return;
    let live = true;
    previewLeave({ userId: Number(f.userId), leaveTypeId: Number(f.leaveTypeId), fromDay: f.fromDay, toDay: f.toDay, halfDay: f.halfDay && one }).then((p) => { if (live) setPrev(p); }, () => {});
    return () => { live = false; };
  }, [f.userId, f.leaveTypeId, f.fromDay, f.toDay, f.halfDay, one]);
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    start(async () => {
      const r = await bookLeave({ ...f, halfDay: f.halfDay && one, reason: String(fd.get("reason") ?? "") } as never);
      if (r.ok) { toast(r.data.approved ? `Leave booked — ${plural(r.data.days, "day")}, shown in Attendance` : `Leave request added — ${plural(r.data.days, "day")}, waiting for approval`); onClose(); router.refresh(); }
      else setErr(r.error);
    });
  }
  const over = prev?.after != null && prev.after < 0;
  return (
    <Modal title="Book leave" onClose={onClose} width="w-[480px]">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        {!userId && <Field label="Staff member" error={fe("userId")}><Select value={f.userId} onChange={(e) => set("userId", e.target.value)} autoFocus><option value="">Pick…</option>{opts.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>}
        <Field label="Leave" error={fe("leaveTypeId")}>
          <Select value={f.leaveTypeId} onChange={(e) => set("leaveTypeId", e.target.value)}>{opts.types.map((t) => <option key={t.id} value={t.id}>{t.name}{t.paid ? "" : " (unpaid)"}</option>)}</Select>
          {!opts.types.length && <p className="mt-1 text-[12px] text-stop">Add leave types under HR settings first.</p>}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="From" error={fe("fromDay")}><Input type="date" value={f.fromDay} onChange={(e) => set("fromDay", e.target.value)} /></Field>
          <Field label="To" error={fe("toDay")}><Input type="date" value={f.toDay} min={f.fromDay} onChange={(e) => set("toDay", e.target.value)} /></Field>
        </div>
        {one && <Checkbox label="Half day" checked={f.halfDay} onChange={(e) => set("halfDay", e.target.checked)} />}
        {prev && (
          <div className="rounded-lg border border-line-soft bg-well px-3 py-2 text-[13px]">
            <div><b>{plural(prev.days, "working day")}</b> <span className="text-ink-soft">(week-offs and holidays skipped)</span></div>
            {type?.limited && prev.left != null && (
              <div className={`mt-1 flex justify-between ${over ? "font-semibold text-stop" : ""}`}><span>{type.name} {f.fromDay.slice(0, 4)}</span><span>{prev.left} left → {prev.after} after{prev.pending ? ` (${prev.pending} waiting)` : ""}</span></div>
            )}
          </div>
        )}
        <Field label="Reason"><Input name="reason" placeholder="optional" /></Field>
        <Checkbox label="Approve now" checked={f.approve} onChange={(e) => set("approve", e.target.checked)} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={pending || !opts.types.length || over}>{pending ? "Booking…" : prev ? `Book ${plural(prev.days, "day")}` : "Book"}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Balances for a year: per person per type, with Edit. */
export function LeaveBalances({ people, balances, year, canEdit }: { people: Array<{ userId: number; name: string; designation: string | null }>; balances: LeaveBalance[]; year: number; canEdit: boolean }) {
  const types = [...new Map(balances.map((b) => [b.leaveTypeId, { id: b.leaveTypeId, name: b.name, limited: b.limited }])).values()];
  const [edit, setEdit] = useState<{ b: LeaveBalance; name: string } | null>(null);
  if (!people.length) return <p className="p-4 text-[13px] text-ink-soft">Nobody working this year.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="dt">
        <thead>
          <tr><th rowSpan={2}>Staff member</th>{types.map((t) => <th key={t.id} colSpan={t.limited ? 4 : 1} className="border-l border-line text-center !text-brand-2">{t.name}</th>)}</tr>
          <tr>{types.map((t) => t.limited ? <Fragment key={t.id}><th className="border-l border-line text-right">Given</th><th className="text-right">Carried</th><th className="text-right">Taken</th><th className="text-right">Left</th></Fragment> : <th key={t.id} className="border-l border-line text-right">Taken</th>)}</tr>
        </thead>
        <tbody>{people.map((p) => (
          <tr key={p.userId}>
            <td><a href={`/staff/${p.userId}`} className="font-medium hover:underline">{p.name}</a>{p.designation && <div className="text-[11.5px] text-ink-soft">{p.designation}</div>}</td>
            {types.map((t) => {
              const b = balances.find((x) => x.userId === p.userId && x.leaveTypeId === t.id)!;
              if (!t.limited) return <td key={t.id} className="border-l border-line-soft text-right tabular-nums">{b.taken || "—"}</td>;
              return <Fragment key={t.id}>
                <td className="border-l border-line-soft text-right tabular-nums">{canEdit ? <button type="button" onClick={() => setEdit({ b, name: p.name })} className="hover:text-accent hover:underline" title="Edit">{b.entitled}{b.customised ? "*" : ""}</button> : b.entitled}</td>
                <td className="text-right tabular-nums text-ink-soft">{b.carried || "—"}</td>
                <td className="text-right tabular-nums">{b.taken || "—"}{b.pending ? <span className="text-ink-soft"> +{b.pending}</span> : null}</td>
                <td className={`text-right font-semibold tabular-nums ${(b.left ?? 0) < 0 ? "text-stop" : ""}`}>{b.left}</td>
              </Fragment>;
            })}
          </tr>
        ))}</tbody>
      </table>
      <p className="px-3 py-2 text-[12px] text-ink-soft">Given = the leave type’s days a year unless changed for the person (*). Carried = last year’s unused days, up to the type’s carry-over. +n = waiting for approval. Click a Given figure to change it.</p>
      {edit && <BalanceModal b={edit.b} name={edit.name} year={year} onClose={() => setEdit(null)} />}
    </div>
  );
}

export function BalanceModal({ b, name, year, onClose }: { b: LeaveBalance; name: string; year: number; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<{ message: string; fieldErrors?: Record<string, string[]> } | null>(null);
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    start(async () => {
      const r = await setLeaveBalance({ userId: b.userId, leaveTypeId: b.leaveTypeId, year, entitled: g("entitled"), carried: g("carried"), notes: g("notes") } as never);
      if (r.ok) { toast("Balance saved"); onClose(); router.refresh(); } else setErr(r.error);
    });
  }
  return (
    <Modal title={`${name} · ${b.name} ${year}`} onClose={onClose} width="w-[420px]">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Days given" hint="Blank = the leave type’s" error={err?.fieldErrors?.entitled}><Input type="number" step="0.5" min={0} name="entitled" defaultValue={b.customised ? b.entitled : ""} placeholder={String(b.entitled)} autoFocus /></Field>
          <Field label="Carried over" hint="Blank = worked out from last year" error={err?.fieldErrors?.carried}><Input type="number" step="0.5" min={0} name="carried" placeholder={String(b.carried)} /></Field>
        </div>
        <Field label="Note"><Input name="notes" defaultValue={b.notes ?? ""} placeholder="optional — why it differs" /></Field>
        <p className="text-[12.5px] text-ink-soft">Taken this year: {b.taken}{b.pending ? ` (+${b.pending} waiting)` : ""}.</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></div>
      </form>
    </Modal>
  );
}

/** Staff page: this year's balances, upcoming / waiting leave, week-off days with Change, Book leave. */
export function StaffLeaveCard({ userId, name, data, opts, canEdit, today }: {
  userId: number; name: string; canEdit: boolean; today: string; opts: LeaveOptions | null;
  data: { year: number; balances: LeaveBalance[]; upcoming: LeaveRequestRow[]; weekOff: number[] };
}) {
  const tz = useTimeZone();
  const [edit, setEdit] = useState<LeaveBalance | null>(null);
  const shown = data.balances.filter((b) => b.limited || b.taken > 0);
  return (
    <div className="gbox flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2"><h2>Leave {data.year}</h2>{canEdit && opts && <BookLeaveButton opts={opts} userId={userId} today={today} small />}</div>
      {shown.length ? shown.map((b) => (
        <div key={b.leaveTypeId} className="text-[13px]">
          <div className="flex justify-between gap-2"><span>{b.name}</span>
            {b.limited ? <button type="button" disabled={!canEdit} onClick={() => setEdit(b)} className={`tabular-nums ${canEdit ? "hover:text-accent hover:underline" : ""}`}><b>{b.left}</b> <span className="text-ink-soft">of {b.entitled + b.carried} left</span></button>
              : <span className="tabular-nums text-ink-soft">{b.taken} taken</span>}
          </div>
          {b.limited && b.entitled + b.carried > 0 && <div className="mt-1 h-1.5 overflow-hidden rounded bg-line-soft"><i className="block h-full bg-accent" style={{ width: `${Math.max(0, Math.min(100, ((b.left ?? 0) / (b.entitled + b.carried)) * 100))}%` }} /></div>}
        </div>
      )) : <p className="text-[13px] text-ink-soft">No leave types yet — add them under HR settings.</p>}
      {data.upcoming.length > 0 && (
        <div className="border-t border-line-soft pt-2">
          <div className="mb-1 text-[12px] font-semibold text-ink-soft">Coming up</div>
          {data.upcoming.map((r) => <div key={r.id} className="flex justify-between gap-2 py-0.5 text-[13px]"><span>{r.typeName} · {dates(r, tz)}</span>{r.status === "pending" ? <Badge tone="amber">waiting</Badge> : <span className="tabular-nums text-ink-soft">{plural(r.days, "day")}</span>}</div>)}
        </div>
      )}
      <div className="flex items-center justify-between gap-2 border-t border-line-soft pt-2 text-[13px]">
        <span><span className="text-ink-soft">Week-off </span>{data.weekOff.length ? data.weekOff.map((d) => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][d]).join(", ") : "none"}</span>
        {canEdit && <WeekOffButton userIds={[userId]} current={data.weekOff} label="Change" title={`${name} · week-off days`} />}
      </div>
      <a href={`/staff/attendance`} className="text-[12.5px] font-semibold text-accent hover:underline">Attendance ›</a>
      {edit && <BalanceModal b={edit} name={name} year={data.year} onClose={() => setEdit(null)} />}
    </div>
  );
}
