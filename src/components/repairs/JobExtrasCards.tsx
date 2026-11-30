"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Checkbox, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { startTimerAction, stopTimerAction, requestPartAction, setPartStatusAction, savePickupAction } from "@/app/(app)/repairs/actions";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { RepairPickup } from "@/lib/db/schema/shop-modules";

/** Job page cards for docs/30 §2 slice E: technician time log, parts to order, pickup & drop. */
type Res = { ok: true; data?: unknown } | { ok: false; error: { message: string } };
function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<Res>, done: string) => start(async () => {
    const r = await fn();
    if (r.ok) { toast(done); router.refresh(); } else toast(r.error.message, "error");
  });
  return { pending, run };
}
const mins = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`);

export function TimeLogCard({ jobId, open, canLog, times }: {
  jobId: number; open: boolean; canLog: boolean;
  times: { rows: Array<{ id: number; name: string; startedAt: string; endedAt: string | null; minutes: number; note: string | null }>; total: number; perPerson: Array<{ name: string; minutes: number }>; mineRunning: boolean };
}) {
  const tz = useTimeZone();
  const { pending, run } = useRun();
  const [showAll, setShowAll] = useState(false);
  if (!times.rows.length && !(open && canLog)) return null;
  const rows = showAll ? times.rows : times.rows.slice(0, 4);
  return (
    <Card className="flex flex-col gap-2 text-[13.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-[15px] font-semibold">Work time</h2>
        {times.total > 0 && <Badge tone="blue">Total {mins(times.total)}</Badge>}
        {times.rows.some((r) => !r.endedAt) && <Badge tone="amber">Clock running</Badge>}
        {open && canLog && (times.mineRunning
          ? <Button type="button" variant="secondary" disabled={pending} onClick={() => run(() => stopTimerAction({ jobId, note: null }), "Clock stopped")}>■ Stop my clock</Button>
          : <Button type="button" disabled={pending} onClick={() => run(() => startTimerAction({ jobId, note: null }), "Clock started")}>▶ Start work</Button>)}
      </div>
      {times.perPerson.length > 1 && <div className="text-ink-soft">{times.perPerson.map((p) => `${p.name} ${mins(p.minutes)}`).join(" · ")}</div>}
      {rows.length > 0 && (
        <table className="dt">
          <thead><tr><th>Who</th><th>Started</th><th>Stopped</th><th className="text-right">Time</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}><td>{r.name}{r.note ? <span className="text-ink-soft"> — {r.note}</span> : null}</td><td>{fmtDateTime(r.startedAt, tz)}</td><td>{r.endedAt ? fmtDateTime(r.endedAt, tz) : <span className="text-accent">running</span>}</td><td className="text-right">{mins(r.minutes)}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {times.rows.length > 4 && <button type="button" className="self-start text-[12.5px] text-accent hover:underline" onClick={() => setShowAll(!showAll)}>{showAll ? "Show less" : `Show all ${times.rows.length}`}</button>}
    </Card>
  );
}

const PART_TONE = { requested: "amber", ordered: "blue", arrived: "neutral", cancelled: "neutral" } as const;
const PART_WORD = { requested: "To order", ordered: "Ordered", arrived: "Arrived", cancelled: "Not needed" } as const;

export function PartsToOrderCard({ jobId, open, canAsk, parts }: {
  jobId: number; open: boolean; canAsk: boolean;
  parts: Array<{ id: number; name: string; quantity: number; supplier: string | null; note: string | null; status: keyof typeof PART_WORD; by: string | null }>;
}) {
  const { pending, run } = useRun();
  const [name, setName] = useState(""); const [qty, setQty] = useState("1"); const [supplier, setSupplier] = useState(""); const [wait, setWait] = useState(true);
  if (!parts.length && !(open && canAsk)) return null;
  const set = (requestId: number, status: "ordered" | "arrived" | "cancelled") => run(() => setPartStatusAction({ jobId, requestId, status, supplier: null }), status === "arrived" ? "Marked arrived" : status === "ordered" ? "Marked ordered" : "Removed");
  return (
    <Card className="flex flex-col gap-2 text-[13.5px]">
      <h2 className="text-[15px] font-semibold">Parts to order</h2>
      {parts.length > 0 && (
        <table className="dt">
          <thead><tr><th>Part</th><th className="w-14 text-right">Qty</th><th>Supplier</th><th className="w-24">State</th><th /></tr></thead>
          <tbody>
            {parts.map((p) => (
              <tr key={p.id}>
                <td>{p.name}{p.note ? <div className="text-[12px] text-ink-soft">{p.note}</div> : null}</td>
                <td className="text-right">{p.quantity}</td>
                <td>{p.supplier ?? "—"}</td>
                <td><Badge tone={PART_TONE[p.status]}>{PART_WORD[p.status]}</Badge></td>
                <td className="whitespace-nowrap text-right">
                  {canAsk && (p.status === "requested" || p.status === "ordered") && <>
                    {p.status === "requested" && <Button type="button" variant="ghost" disabled={pending} onClick={() => set(p.id, "ordered")}>Ordered</Button>}
                    <Button type="button" variant="secondary" disabled={pending} onClick={() => set(p.id, "arrived")}>Arrived</Button>
                    <button type="button" className="ml-1 rounded px-2 text-ink-soft hover:bg-zebra hover:text-stop" aria-label="Not needed" title="Not needed" disabled={pending} onClick={() => set(p.id, "cancelled")}>✕</button>
                  </>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && canAsk && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => {
          e.preventDefault();
          run(() => requestPartAction({ jobId, name, quantity: Number(qty) || 1, productId: null, supplier: supplier || null, note: null, waitForIt: wait }), "Part added to order");
          setName(""); setQty("1");
        }}>
          <Field label="Part"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Display, battery…" required className="!w-56" /></Field>
          <Field label="Qty"><Input type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} className="!w-16" /></Field>
          <Field label="Supplier"><Input value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="Optional" className="!w-40" /></Field>
          <Checkbox label="Job waits for it" checked={wait} onChange={(e) => setWait(e.target.checked)} />
          <Button type="submit" variant="secondary" disabled={pending || !name.trim()}>+ Add</Button>
        </form>
      )}
      <p className="text-[12px] text-ink-soft">Adding a part moves the job to Waiting for parts; when the last one arrives it goes back to In progress.</p>
    </Card>
  );
}

const toLocal = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso); if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** One leg of a pickup & drop: where, when, done. */
function Leg({ label, l, tz }: { label: string; l: RepairPickup["pickup"]; tz: string }) {
  if (!l) return null;
  return <div><span className="text-ink-soft">{label}: </span>{l.address ?? "—"}{l.at ? <span className="text-ink-soft"> · {fmtDateTime(l.at, tz)}</span> : null}{l.done ? <Badge tone="blue">Done</Badge> : null}</div>;
}

export function PickupCard({ jobId, canEdit, pickup, staff, sym }: { jobId: number; canEdit: boolean; pickup: RepairPickup; staff: Array<{ id: number; name: string }>; sym: string }) {
  const tz = useTimeZone();
  const { pending, run } = useRun();
  const has = !!(pickup.pickup || pickup.drop);
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({
    pAddr: pickup.pickup?.address ?? "", pAt: toLocal(pickup.pickup?.at), pDone: !!pickup.pickup?.done,
    dAddr: pickup.drop?.address ?? "", dAt: toLocal(pickup.drop?.at), dDone: !!pickup.drop?.done,
    rider: pickup.riderId ? String(pickup.riderId) : "", charge: pickup.charge ?? "", note: pickup.note ?? "",
  });
  if (!has && !canEdit) return null;
  const rider = staff.find((u) => u.id === pickup.riderId)?.name;
  const iso = (v: string) => (v ? new Date(v).toISOString() : null);
  const save = () => run(() => savePickupAction({
    jobId, pickup: { address: f.pAddr || null, at: iso(f.pAt), done: f.pDone }, drop: { address: f.dAddr || null, at: iso(f.dAt), done: f.dDone },
    riderId: f.rider ? Number(f.rider) : null, charge: f.charge === "" ? null : Number(f.charge), note: f.note || null,
  }), "Pickup & drop saved");
  return (
    <Card className="flex flex-col gap-2 text-[13.5px]">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 text-[15px] font-semibold">Pickup &amp; drop</h2>
        {canEdit && !editing && <Button type="button" variant="ghost" onClick={() => setEditing(true)}>{has ? "Edit" : "+ Add pickup / drop"}</Button>}
      </div>
      {!editing && has && <>
        <Leg label="Pickup" l={pickup.pickup} tz={tz} />
        <Leg label="Drop" l={pickup.drop} tz={tz} />
        {(rider || pickup.charge) && <div className="text-ink-soft">{rider ? `Rider: ${rider}` : ""}{rider && pickup.charge ? " · " : ""}{pickup.charge ? `Charge ${sym}${pickup.charge} (add it to the bill as labour)` : ""}</div>}
        {pickup.note && <div className="text-ink-soft">{pickup.note}</div>}
      </>}
      {editing && (
        <div className="flex flex-col gap-2">
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_200px_auto]">
            <Field label="Pickup from"><Input value={f.pAddr} onChange={(e) => setF({ ...f, pAddr: e.target.value })} placeholder="Address" /></Field>
            <Field label="When"><Input type="datetime-local" value={f.pAt} onChange={(e) => setF({ ...f, pAt: e.target.value })} /></Field>
            <div className="self-end pb-2"><Checkbox label="Picked up" checked={f.pDone} onChange={(e) => setF({ ...f, pDone: e.target.checked })} /></div>
            <Field label="Drop at"><Input value={f.dAddr} onChange={(e) => setF({ ...f, dAddr: e.target.value })} placeholder="Address" /></Field>
            <Field label="When"><Input type="datetime-local" value={f.dAt} onChange={(e) => setF({ ...f, dAt: e.target.value })} /></Field>
            <div className="self-end pb-2"><Checkbox label="Dropped" checked={f.dDone} onChange={(e) => setF({ ...f, dDone: e.target.checked })} /></div>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Rider"><Select value={f.rider} onChange={(e) => setF({ ...f, rider: e.target.value })}><option value="">—</option>{staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
            <Field label={`Charge (${sym})`}><Input type="number" min={0} step="any" value={f.charge} onChange={(e) => setF({ ...f, charge: e.target.value })} className="!w-28" /></Field>
            <Field label="Note"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} className="!w-56" /></Field>
            <span className="flex-1" />
            <Button type="button" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            <Button type="button" disabled={pending} onClick={() => { save(); setEditing(false); }}>Save</Button>
          </div>
        </div>
      )}
    </Card>
  );
}
