"use client";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setAttendanceDay, markAttendanceDay, setWeekOff } from "@/lib/services/attendance-actions";
import type { AttendanceGrid as Grid, AttendanceRow, GridPerson } from "@/lib/services/attendance";
import { Alert, Button, Choice, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useTimeZone } from "@/components/phone/CountryContext";

/**
 * docs/32 H3 — the month grid (docs/mockups/hrm-attendance-leave.html §1). A day nobody touched is worked; click a
 * cell to cycle worked → absent → half day → clear (on a day off: worked → half → clear); right-click (long-press)
 * for in / out, hours, overtime, leave and a note. A day number marks that day for everyone shown.
 */

const DOW = ["S", "M", "T", "W", "T", "F", "S"];
export const DOW_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
type Status = AttendanceRow["status"] | "clear";

const isOff = (p: GridPerson, d: { day: string; dow: number }) => p.weekOff.includes(d.dow) || p.holidays.includes(d.day);
const employed = (p: GridPerson, day: string) => (!p.joinedOn || p.joinedOn <= day) && (!p.leftOn || p.leftOn >= day);

function look(c: AttendanceRow | undefined, off: boolean): { text: string; cls: string; title: string } {
  if (!c) return off ? { text: "", cls: "bg-zebra", title: "Day off" } : { text: "·", cls: "text-[#9AA6BA]", title: "Worked" };
  const ot = c.overtime > 0 ? ` · ${c.overtime} h overtime` : "", hrs = c.hours != null ? ` · ${c.hours} h` : "";
  switch (c.status) {
    case "absent": return { text: "A", cls: "bg-stop-soft font-bold text-stop", title: `Absent${c.note ? ` · ${c.note}` : ""}` };
    case "half": return { text: c.leaveTypeId ? "½L" : "½", cls: "bg-[#EEF3FC] font-bold text-brand-2", title: `Half day${c.leaveName ? ` · ${c.leaveName}` : ""}${hrs}` };
    case "leave": return c.paidLeave
      ? { text: "L", cls: "bg-brand-soft font-bold text-accent", title: c.leaveName ?? "Leave" }
      : { text: "U", cls: "bg-stop-soft font-semibold text-stop", title: `${c.leaveName ?? "Leave"} (unpaid)` };
    default: return off
      ? { text: "W", cls: "bg-zebra font-bold text-accent", title: `Worked a day off${hrs}${ot}` }
      : { text: c.overtime > 0 ? "+" : "✓", cls: "font-semibold text-accent", title: `Worked${hrs}${ot}${c.note ? ` · ${c.note}` : ""}` };
  }
}
/** What a click turns a day into. */
function next(c: AttendanceRow | undefined, off: boolean): Status {
  const now = c?.status;
  if (off) return !now ? "present" : now === "present" ? "half" : "clear";
  return !now || now === "present" ? "absent" : now === "absent" ? "half" : "clear";
}

export function AttendanceGrid({ grid, canEdit }: { grid: Grid; canEdit: boolean }) {
  const router = useRouter();
  const [people, setPeople] = useState(grid.people);
  const [seenPeople, setSeenPeople] = useState(grid.people);
  if (seenPeople !== grid.people) { setSeenPeople(grid.people); setPeople(grid.people); }
  const [, start] = useTransition();
  const [day, setDay] = useState<{ p: GridPerson; d: string } | null>(null);
  const [col, setCol] = useState<string | null>(null);

  function put(userId: number, d: string, c: AttendanceRow | null) {
    setPeople((ps) => ps.map((p) => {
      if (p.userId !== userId) return p;
      const cells = { ...p.cells };
      if (c) cells[d] = c; else delete cells[d];
      return { ...p, cells };
    }));
  }
  function click(p: GridPerson, d: { day: string; dow: number }) {
    if (!canEdit) return;
    const c = p.cells[d.day];
    if (c?.leaveRequestId) { toast("This day is booked leave — cancel it under Leave to change it", "error"); return; }
    const off = isOff(p, d), status = next(c, off);
    const before = c ?? null;
    const plain = status === "clear" || (status === "present" && !off);
    put(p.userId, d.day, plain ? null : { ...(c ?? { day: d.day, leaveTypeId: null, leaveName: null, paidLeave: null, leaveRequestId: null, hours: null, overtime: 0, inAt: null, outAt: null, note: null, source: "grid" }), status: status as AttendanceRow["status"], ...(status === "half" ? { leaveTypeId: null, leaveName: null, paidLeave: null } : {}) });
    start(async () => {
      const r = await setAttendanceDay({ userId: p.userId, day: d.day, status, hours: c?.hours ?? "", overtimeHours: c?.overtime ?? 0, inAt: "", outAt: "", note: c?.note ?? "", leaveTypeId: "" } as never);
      if (!r.ok) { put(p.userId, d.day, before); toast(r.error.message, "error"); return; }
      router.refresh();
    });
  }

  const totalsHead = ["Worked", "Absent", "Leave", "OT h"];
  // the totals stay on screen while the days scroll under them (at laptop width the last ones were cut off)
  const RIGHT = ["right-[156px]", "right-[104px]", "right-[52px]", "right-0"];
  const tot = (i: number) => `sticky ${RIGHT[i]} z-[1] w-[52px] min-w-[52px] border-l px-2 text-right tabular-nums ${i === 0 ? "border-line shadow-[-6px_0_6px_-6px_rgba(16,24,40,.18)]" : "border-line-soft"}`;
  return (
    <div>
      <div className="overflow-x-auto rounded-[10px] border border-line bg-white">
        <table className="w-full border-collapse text-[12px]">
          <thead><tr>
            <th className="sticky left-0 z-[1] min-w-[160px] border-b border-line bg-well px-2.5 py-1.5 text-left text-[12.5px] font-semibold text-ink-soft">Staff member</th>
            {grid.days.map((d) => {
              const today = d.day === grid.today, off = d.holiday != null;
              return (
                <th key={d.day} title={d.holiday ?? undefined} className={`h-[34px] w-[26px] min-w-[26px] border-b border-l border-line border-l-line-soft p-0 text-center font-semibold ${today ? "bg-brand text-white" : off ? "bg-zebra text-ink-soft" : "bg-well text-ink-soft"}`}>
                  {canEdit ? <button type="button" onClick={() => setCol(d.day)} className="h-full w-full hover:underline" title={`Mark ${d.day} for everyone`}>{Number(d.day.slice(8))}<span className={`block text-[10px] font-normal ${today ? "text-white" : ""}`}>{DOW[d.dow]}</span></button>
                    : <>{Number(d.day.slice(8))}<span className="block text-[10px] font-normal">{DOW[d.dow]}</span></>}
                </th>
              );
            })}
            {totalsHead.map((h, i) => <th key={h} className={`${tot(i)} whitespace-nowrap border-b border-b-line bg-brand-soft text-[11.5px] font-semibold text-brand-2`}>{h}</th>)}
          </tr></thead>
          <tbody>{people.map((p) => (
            <tr key={p.userId} className="border-b border-line-soft last:border-0">
              <td className="sticky left-0 z-[1] bg-white px-2.5 py-1">
                <a href={`/staff/${p.userId}`} className="font-medium hover:underline">{p.name}</a>
                <div className="text-[11px] text-ink-soft">{p.designation ?? ""}{p.weekOff.length ? `${p.designation ? " · " : ""}off ${p.weekOff.map((d) => DOW_NAMES[d]!.slice(0, 3)).join(", ")}` : ""}</div>
              </td>
              {grid.days.map((d) => {
                if (!employed(p, d.day)) return <td key={d.day} className="border-l border-line-soft bg-[#FAFBFD]" />;
                const off = isOff(p, d), l = look(p.cells[d.day], off);
                return (
                  <td key={d.day} title={l.title} className={`h-[32px] select-none border-l border-line-soft p-0 text-center ${l.cls} ${canEdit ? "cursor-pointer hover:outline hover:outline-1 hover:outline-accent" : ""}`}
                    onClick={() => click(p, d)} onContextMenu={(e) => { if (!canEdit) return; e.preventDefault(); setDay({ p, d: d.day }); }}>{l.text}</td>
                );
              })}
              <td className={`${tot(0)} bg-white`}>{p.totals.worked + p.totals.offWorked}</td>
              <td className={`${tot(1)} bg-white ${p.totals.absent ? "font-semibold text-stop" : "text-ink-soft"}`}>{p.totals.absent + p.totals.half / 2 || "—"}</td>
              <td className={`${tot(2)} bg-white`}>{p.totals.paidLeave + p.totals.unpaidLeave || "—"}</td>
              <td className={`${tot(3)} bg-white`}>{p.totals.overtime || "—"}</td>
            </tr>
          ))}</tbody>
        </table>
        {!people.length && <p className="p-4 text-[13px] text-ink-soft">Nobody here this month.</p>}
        <div className="flex flex-wrap gap-3.5 border-t border-line-soft px-3.5 py-2 text-[12px] text-ink-soft">
          {[["·", "text-[#9AA6BA]", "worked"], ["A", "bg-stop-soft text-stop", "absent"], ["½", "bg-[#EEF3FC] text-brand-2", "half day"], ["L", "bg-brand-soft text-accent", "paid leave"], ["U", "bg-stop-soft text-stop", "unpaid leave"], ["", "bg-zebra", "week-off / holiday"], ["W", "bg-zebra text-accent", "worked a day off"], ["+", "text-accent", "overtime"]].map(([t, c, l]) => (
            <span key={l}><i className={`mr-1 inline-block h-[18px] w-[18px] rounded text-center align-[-4px] text-[11px] font-bold not-italic leading-[18px] ${c}`}>{t}</i>{l}</span>
          ))}
          {canEdit && <span className="ml-auto">Click a cell to change it · right-click for times, hours and overtime</span>}
        </div>
      </div>
      {day && <DayModal person={day.p} day={day.d} grid={grid} onClose={() => setDay(null)} onSaved={() => { setDay(null); router.refresh(); }} />}
      {col && <ColumnModal day={col} people={people} onClose={() => setCol(null)} onDone={() => { setCol(null); router.refresh(); }} />}
    </div>
  );
}

/** HH:MM of an instant on the business clock (for a time input). */
const hm = (v: string | null, tz: string | null | undefined) => (v ? new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz ?? undefined }).format(new Date(v)) : "");

function DayModal({ person, day, grid, onClose, onSaved }: { person: GridPerson; day: string; grid: Grid; onClose: () => void; onSaved: () => void }) {
  const tz = useTimeZone();
  const c = person.cells[day];
  const booked = !!c?.leaveRequestId;
  const [status, setStatus] = useState<AttendanceRow["status"]>(c?.status ?? "present");
  const [leaveTypeId, setLeaveTypeId] = useState(c?.leaveTypeId ? String(c.leaveTypeId) : "");
  const [pending, start] = useTransition();
  const [err, setErr] = useState<{ message: string; fieldErrors?: Record<string, string[]> } | null>(null);
  const fe = (k: string) => err?.fieldErrors?.[k];
  const label = new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  function save(e: React.FormEvent<HTMLFormElement>, clear = false) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget.form ?? e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    start(async () => {
      const r = await setAttendanceDay({ userId: person.userId, day, status: clear ? "clear" : status, hours: g("hours"), overtimeHours: g("overtimeHours"), inAt: g("inAt"), outAt: g("outAt"), note: g("note"),
        leaveTypeId: status === "leave" || status === "half" ? leaveTypeId : "" } as never);
      if (r.ok) onSaved(); else setErr(r.error);
    });
  }
  return (
    <Modal title={`${person.name} · ${label}`} onClose={onClose} width="w-[420px]">
      <form onSubmit={save} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        {booked && <Alert tone="info">Booked leave ({c?.leaveName}) — times and overtime can be added; cancel the leave under Leave to change the day.</Alert>}
        <Field label="Day">
          <div className="grid grid-cols-4 gap-1.5">{(["present", "absent", "half", "leave"] as const).map((s) => (
            <Choice key={s} on={status === s} disabled={booked && s !== c?.status} onClick={() => setStatus(s)} className="!h-8 !text-[13px]">{{ present: "Worked", absent: "Absent", half: "Half day", leave: "Leave" }[s]}</Choice>
          ))}</div>
        </Field>
        {(status === "leave" || status === "half") && (
          <Field label={status === "half" ? "Other half is (optional)" : "Leave"} error={fe("leaveTypeId")}>
            <Select value={leaveTypeId} onChange={(e) => setLeaveTypeId(e.target.value)} disabled={booked}>
              <option value="">{status === "half" ? "Unpaid (not on leave)" : "Pick the leave"}</option>
              {grid.leaveTypes.map((t) => <option key={t.id} value={t.id}>{t.name}{t.paid ? "" : " (unpaid)"}</option>)}
            </Select>
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="In" error={fe("inAt")}><Input type="time" name="inAt" defaultValue={hm(c?.inAt ?? null, tz)} /></Field>
          <Field label="Out" error={fe("outAt")}><Input type="time" name="outAt" defaultValue={hm(c?.outAt ?? null, tz)} /></Field>
          <Field label="Hours worked" hint="Blank = from in / out, or a normal day" error={fe("hours")}><Input type="number" step="any" min={0} max={24} name="hours" defaultValue={c?.hours ?? ""} /></Field>
          <Field label="Overtime hours" error={fe("overtimeHours")}><Input type="number" step="any" min={0} max={24} name="overtimeHours" defaultValue={c?.overtime || ""} /></Field>
        </div>
        <Field label="Note"><Input name="note" defaultValue={c?.note ?? ""} placeholder="optional" /></Field>
        <div className="flex justify-end gap-2">
          {c && !booked && <Button type="button" variant="secondary" className="mr-auto" disabled={pending} onClick={(e) => save(e as never, true)}>Clear the day</Button>}
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
        </div>
      </form>
    </Modal>
  );
}

function ColumnModal({ day, people, onClose, onDone }: { day: string; people: GridPerson[]; onClose: () => void; onDone: () => void }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const ids = useMemo(() => people.filter((p) => employed(p, day)).map((p) => p.userId), [people, day]);
  const label = new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  const mark = (status: "present" | "absent" | "half" | "clear") => start(async () => {
    const r = await markAttendanceDay({ day, userIds: ids, status });
    if (r.ok) { toast(`${label}: ${r.data.marked} marked`); onDone(); } else setErr(r.error.message);
  });
  return (
    <Modal title={label} onClose={onClose} width="w-[400px]">
      <div className="flex flex-col gap-2 p-4">
        {err && <Alert>{err}</Alert>}
        <p className="text-[13px] text-ink-soft">Mark this day for the {ids.length} people shown. Booked leave and paid days are left as they are.</p>
        <Button type="button" disabled={pending || !ids.length} onClick={() => mark("present")}>Everyone worked</Button>
        <Button type="button" variant="secondary" disabled={pending || !ids.length} onClick={() => mark("absent")}>Everyone absent (closed)</Button>
        <Button type="button" variant="secondary" disabled={pending || !ids.length} onClick={() => mark("half")}>Everyone half day</Button>
      </div>
    </Modal>
  );
}

/** Toolbar: "Everyone worked today". */
export function EveryoneWorked({ day, userIds }: { day: string; userIds: number[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return <Button type="button" variant="secondary" disabled={pending || !userIds.length} onClick={() => start(async () => {
    const r = await markAttendanceDay({ day, userIds, status: "present" });
    if (r.ok) { toast("Everyone marked as worked today"); router.refresh(); } else toast(r.error.message, "error");
  })}>Everyone worked today</Button>;
}

/** Week-off days for one person (staff page) or everyone shown (attendance toolbar). */
export function WeekOffButton({ userIds, current, label = "Week-offs", title }: { userIds: number[]; current: number[]; label?: string; title?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState<number[]>(current);
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const save = () => start(async () => {
    const r = await setWeekOff({ userIds, days });
    if (r.ok) { setOpen(false); toast(`Week-offs saved for ${r.data.people === 1 ? "them" : `${r.data.people} people`}`); router.refresh(); } else setErr(r.error.message);
  });
  return <>
    <Button type="button" variant="secondary" className={label === "Change" ? "!h-7 !px-2 !text-[12.5px]" : ""} onClick={() => { setDays(current); setErr(null); setOpen(true); }}>{label}</Button>
    {open && <Modal title={title ?? (userIds.length === 1 ? "Week-off days" : `Week-off days for ${userIds.length} people`)} onClose={() => setOpen(false)} width="w-[440px]">
      <div className="flex flex-col gap-3 p-4">
        {err && <Alert>{err}</Alert>}
        <div className="grid grid-cols-7 gap-1">{DOW_NAMES.map((n, i) => <Choice key={n} on={days.includes(i)} onClick={() => setDays((d) => d.includes(i) ? d.filter((x) => x !== i) : [...d, i])} className="!h-9 !px-0 !text-[12.5px]">{n.slice(0, 3)}</Choice>)}</div>
        <p className="text-[12.5px] text-ink-soft">A daily wage isn’t paid on a week-off unless they work it; a monthly salary doesn’t change. Leave skips these days.{userIds.length > 1 ? " This replaces each person’s own days." : ""}</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button type="button" disabled={pending} onClick={save}>{pending ? "Saving…" : "Save"}</Button></div>
      </div>
    </Modal>}
  </>;
}
