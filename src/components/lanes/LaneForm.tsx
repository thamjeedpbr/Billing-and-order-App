"use client";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { findLaneCustomers, saveLane, setStopLocation } from "@/lib/services/lanes";
import { LocationSheet } from "@/components/lanes/LocationPicker";
import { firstPinned } from "@/lib/geo";
import { GripIcon, useDragOrder } from "@/lib/use-drag-order";
import { optimiseOrder } from "@/lib/osrm";
import { LaneMap } from "@/components/lanes/LaneMap";
import { PhoneText } from "@/components/phone/PhoneText";

type Opt = { id: number; name: string };
export type StopDraft = { contactId: number; name: string; mobile: string | null; due: string; latitude: string | null; longitude: string | null };

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Building a round: the details on the left, stops in the order the van drives them, reps and schedule on the right.
 * The stop order is the lane — everything else is description — so the list is the main body of the editor.
 */
export function LaneForm({ initial, staff, locations, priceGroups, canAssignReps, canSetLocation = false, sym }: {
  initial: {
    id: number | null; name: string; code: string; description: string; status: string; color: string;
    locationId: number | null; priceGroupId: number | null; scheduleDays: number[]; everyNDays: number | null;
    stops: StopDraft[]; repUserIds: number[];
  };
  staff: Opt[];
  locations: Opt[];
  priceGroups: Opt[];
  canAssignReps: boolean;
  canSetLocation?: boolean;
  sym: string;
}) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [stops, setStops] = useState<StopDraft[]>(initial.stops);
  const [reps, setReps] = useState<number[]>(initial.repUserIds);
  const [picker, setPicker] = useState(false);
  const [pinFor, setPinFor] = useState<StopDraft | null>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState("");

  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const owed = useMemo(() => stops.reduce((a, s) => a + Math.max(0, Number(s.due)), 0), [stops]);
  const unmapped = stops.filter((s) => !s.latitude || !s.longitude).length;
  const pinned = stops.length - unmapped;

  // Drag the grip to reorder; the arrows do the same thing for keyboard and for a shaky hand in a van.
  const drag = useDragOrder(stops, setStops, (s) => s.contactId);

  // Let the roads pick the order: a shortest-drive solve through the pinned stops, keeping the first one as the
  // start. Unpinned stops cannot be routed, so they keep their places at the end rather than being dropped.
  const [optimising, setOptimising] = useState(false);
  const [optimiseNote, setOptimiseNote] = useState("");
  const optimise = async () => {
    setOptimising(true); setOptimiseNote("");
    try {
      const order = await optimiseOrder(stops);
      if (!order) { setOptimiseNote("Needs at least 3 stops with a map pin to work out an order."); return; }
      const moved = order.map((i) => stops[i]!);
      const rest = stops.filter((s) => !moved.includes(s));
      setStops([...moved, ...rest]);
      setOptimiseNote("Reordered for the shortest drive. Check it, then save.");
    } catch {
      setOptimiseNote("Could not reach the routing service — the order is unchanged.");
    } finally { setOptimising(false); }
  };

  const submit = () => start(async () => {
    setError("");
    const r = await saveLane({
      id: form.id, name: form.name, code: form.code || null, description: form.description || null,
      color: form.color || null, status: form.status as "active" | "inactive",
      locationId: form.locationId, priceGroupId: form.priceGroupId,
      scheduleDays: form.everyNDays ? [] : form.scheduleDays, everyNDays: form.everyNDays,
      contactIds: stops.map((s) => s.contactId),
      repUserIds: reps,
    });
    if (r.ok) { toast(form.id ? "Lane saved" : "Lane created"); router.push(`/lanes/${r.data.id}`); }
    else setError(r.error.message);
  });

  return (
    <form className="contents" onSubmit={(e) => { e.preventDefault(); submit(); }} data-hotkey-form>
      <EditorLayout
        backHref={form.id ? `/lanes/${form.id}` : "/lanes"}
        title={form.id ? "Edit lane" : "New lane"}
        subtitle={form.id ? "Change the round, its stops and who works it" : "Name the round, then add the shops it visits in driving order"}
        hints={[["Ctrl+S", "save"], ["Esc", "back"]]}
        side={<>
          <SideSection title="Where">
            <Field label="Location" hint="Which branch the van goes out from">
              <Select value={form.locationId ?? ""} onChange={(e) => set("locationId", e.target.value === "" ? null : Number(e.target.value))}>
                <option value="">—</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </Select>
            </Field>
            <Field label="Price group" hint="A wholesale beat can price differently from a retail one">
              <Select value={form.priceGroupId ?? ""} onChange={(e) => set("priceGroupId", e.target.value === "" ? null : Number(e.target.value))}>
                <option value="">Default prices</option>{priceGroups.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
          </SideSection>

          <SideSection title="When">
            <div className="flex flex-wrap gap-1">
              {DAYS.map((d, i) => (
                <button
                  key={d} type="button"
                  onClick={() => set("scheduleDays", form.scheduleDays.includes(i) ? form.scheduleDays.filter((x) => x !== i) : [...form.scheduleDays, i].sort())}
                  className={`h-7 w-10 rounded-md border text-[12px] font-semibold ${form.scheduleDays.includes(i) ? "border-brand-2 bg-brand text-white" : "border-line bg-white text-ink-soft hover:bg-zebra"}`}
                >{d}</button>
              ))}
            </div>
            <Field label="Or every N days" hint="A weekly beat that does not fall on fixed days">
              <Input type="number" min={1} value={form.everyNDays ?? ""} onChange={(e) => set("everyNDays", e.target.value === "" ? null : Number(e.target.value))} />
            </Field>
          </SideSection>

          <SideSection title="Reps">
            {!canAssignReps ? (
              <p className="text-[12px] text-ink-soft">You cannot change who is assigned to this round.</p>
            ) : staff.length === 0 ? (
              <p className="text-[12px] text-ink-soft">No active users to assign.</p>
            ) : (
              <div className="flex flex-col">
                {staff.map((u) => (
                  <Checkbox key={u.id} label={u.name} checked={reps.includes(u.id)}
                    onChange={() => setReps((r) => r.includes(u.id) ? r.filter((x) => x !== u.id) : [...r, u.id])} />
                ))}
              </div>
            )}
          </SideSection>

          <SideSection title="This round">
            <dl className="flex flex-col gap-1 text-[12.5px]">
              <Row label="Stops" value={String(stops.length)} />
              <Row label="Owed now" value={fmt(owed, sym)} tone={owed > 0.005 ? "red" : "green"} />
              <Row label="Without a map pin" value={String(unmapped)} tone={unmapped ? "amber" : "green"} />
            </dl>
          </SideSection>
        </>}
        footer={<div className="flex flex-col gap-2">
          {error && <div className="rounded-md border border-red-200 bg-red-50 px-2 py-1.5 text-[12px] text-red-800">{error}</div>}
          <div className="flex gap-1.5">
            <Button type="button" variant="secondary" onClick={() => router.back()} hotkey="Esc">Cancel</Button>
            <Button type="submit" variant="primary" className="flex-1" disabled={pending || !form.name.trim()} hotkey="Ctrl+S" data-hotkey="save">
              {pending ? "Saving…" : form.id ? "Save lane" : "Create lane"}
            </Button>
          </div>
        </div>}
      >
        <div className="flex flex-col gap-4">
          <div className="grid gap-2 sm:grid-cols-4">
            <div className="sm:col-span-2">
              <Field label="Lane name" required hint="What the reps call it — &ldquo;North Market round&rdquo;">
                <Input value={form.name} onChange={(e) => set("name", e.target.value)} autoFocus placeholder="Lane A — North Market" />
              </Field>
            </div>
            <Field label="Code"><Input value={form.code} onChange={(e) => set("code", e.target.value)} placeholder="A-01" /></Field>
            <Field label="Status">
              <Select value={form.status} onChange={(e) => set("status", e.target.value)}>
                <option value="active">Active</option><option value="inactive">Inactive</option>
              </Select>
            </Field>
          </div>
          <Field label="Description" hint="Optional — anything a stand-in rep should know before driving it">
            <Textarea rows={2} value={form.description} onChange={(e) => set("description", e.target.value)} />
          </Field>

          {/* The route as it stands. Dragging a row redraws it, so the order is judged against the roads rather than a list. */}
          <LaneMap
            stops={stops.map((s) => ({ contactId: s.contactId, name: s.name, latitude: s.latitude, longitude: s.longitude }))}
            height={300}
          />

          <div className="overflow-hidden rounded-md border border-line bg-white">
            <div className="flex items-center gap-2 border-b border-line-soft bg-zebra px-3 py-1.5">
              <span className="text-[12px] font-semibold text-ink-soft">Stops ({stops.length})<span className="max-sm:hidden"> — drag the grip to set the driving order</span></span>
              <span className="flex-1" />
              {pinned >= 3 && <Button type="button" variant="secondary" onClick={optimise} disabled={optimising}>{optimising ? "Working out the route…" : "Optimise order"}</Button>}
              <Button type="button" variant="secondary" onClick={() => setPicker(true)}>Add shops</Button>
            </div>
            {stops.length === 0 ? (
              <p className="px-3 py-8 text-center text-[13px] text-ink-soft">No stops yet. Add the shops this round visits.</p>
            ) : (
              <table className="dt">
                <thead><tr><th className="w-6" /><th className="w-8">#</th><th>Shop</th><th className="num max-sm:hidden">Owes</th><th>Map</th><th className="act">Order</th></tr></thead>
                <tbody>
                  {stops.map((s, i) => (
                    <tr
                      key={s.contactId}
                      {...drag.rowProps(i)}
                      className={drag.dragging === s.contactId ? "opacity-40" : drag.over === s.contactId ? "bg-brand-soft" : undefined}
                    >
                      <td className="text-ink-soft max-sm:!hidden"><span {...drag.handleProps(i)} className="inline-flex cursor-grab active:cursor-grabbing"><GripIcon /></span></td>
                      <td className="num text-ink-soft">{i + 1}</td>
                      <td><span className="font-medium">{s.name}</span>{s.mobile && <span className="ml-1.5 text-[11.5px] text-ink-soft"><PhoneText value={s.mobile} /></span>}</td>
                      <td className={`num max-sm:hidden ${Number(s.due) > 0.005 ? "font-semibold text-red-700" : "text-ink-soft"}`}>{Number(s.due) > 0.005 ? fmt(s.due, sym) : "—"}</td>
                      <td className="text-[12px]">
                        {canSetLocation
                          ? <button type="button" onClick={() => setPinFor(s)} className={`rounded px-1.5 py-0.5 font-semibold hover:bg-sel ${s.latitude && s.longitude ? "text-accent" : "text-accent-2 underline"}`} title="Set the map pin">{s.latitude && s.longitude ? "📍 pinned" : "set pin"}</button>
                          : s.latitude && s.longitude ? <span className="text-accent">pinned</span> : <span className="text-accent-2">no pin</span>}
                      </td>
                      <td className="act">
                        <span className="inline-flex gap-1">
                          <Mini title="Move up" onClick={() => drag.moveBy(i, -1)} disabled={i === 0}>↑</Mini>
                          <Mini title="Move down" onClick={() => drag.moveBy(i, 1)} disabled={i === stops.length - 1}>↓</Mini>
                          <Mini title="Remove from this round" onClick={() => setStops(stops.filter((x) => x.contactId !== s.contactId))}>✕</Mini>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {optimiseNote && <p className="border-t border-line-soft bg-brand-soft px-3 py-1.5 text-[11.5px] text-brand-2">{optimiseNote}</p>}
            {unmapped > 0 && (
              <p className="border-t border-line-soft bg-brand-soft px-3 py-1.5 text-[11.5px] text-accent-2">
                {unmapped} stop{unmapped === 1 ? " has" : "s have"} no map pin, so the route cannot navigate to {unmapped === 1 ? "it" : "them"}. Set pins from the stop menu on the lane, or while standing there on a round.
              </p>
            )}
          </div>
        </div>
      </EditorLayout>

      {pinFor && (
        <LocationSheet
          title={`Map pin for ${pinFor.name}`}
          initial={pinFor.latitude && pinFor.longitude ? { lat: Number(pinFor.latitude), lng: Number(pinFor.longitude) } : null}
          near={firstPinned(stops)}
          note="Saved on the customer straight away — it does not wait for this lane to be saved."
          onClose={() => setPinFor(null)}
          onSave={async (v) => {
            const r = await setStopLocation({ contactId: pinFor.contactId, latitude: v?.lat ?? null, longitude: v?.lng ?? null });
            if (!r.ok) return r.error.message;
            setStops((all) => all.map((x) => x.contactId === pinFor.contactId ? { ...x, latitude: r.data.latitude, longitude: r.data.longitude } : x));
            toast(v ? "Pin saved" : "Pin cleared"); setPinFor(null); return null;
          }}
        />
      )}
      {picker && <StopPicker chosen={stops} onClose={() => setPicker(false)} onAdd={(rows) => {
        // Keep the order already worked out, and append what is new at the end.
        const have = new Set(stops.map((s) => s.contactId));
        setStops([...stops, ...rows.filter((r) => !have.has(r.contactId))]);
        setPicker(false);
      }} sym={sym} />}
    </form>
  );
}

function Row({ label, value, tone = "neutral" }: { label: string; value: string; tone?: "neutral" | "green" | "amber" | "red" }) {
  const t = { neutral: "text-ink", green: "text-accent", amber: "text-accent-2", red: "text-red-700" }[tone];
  return <div className="flex justify-between"><dt className="text-ink-soft">{label}</dt><dd className={`font-semibold tabular-nums ${t}`}>{value}</dd></div>;
}

function Mini({ title, onClick, disabled, children }: { title: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return <button type="button" title={title} onClick={onClick} disabled={disabled} className="inline-flex h-6 w-6 items-center justify-center rounded text-ink-soft hover:bg-sel disabled:opacity-30">{children}</button>;
}

/** Pick the shops on the round. Shows what each owes, because a collection beat is built around who is behind. */
function StopPicker({ chosen, onClose, onAdd, sym }: { chosen: StopDraft[]; onClose: () => void; onAdd: (rows: StopDraft[]) => void; sym: string }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<StopDraft[]>([]);
  const [picked, setPicked] = useState<Record<number, StopDraft>>({});
  const [searching, start] = useTransition();
  const have = new Set(chosen.map((c) => c.contactId));

  const search = () => start(async () => {
    const r = await findLaneCustomers({ search: q, exclude: [] });
    if (!r.ok) return toast(r.error.message, "error");
    setRows(r.data.map((c) => ({ contactId: c.id, name: c.name, mobile: c.mobile, due: c.due, latitude: c.latitude, longitude: c.longitude })));
  });

  return (
    <Modal title="Add shops to this round" onClose={onClose} width="w-[620px]">
      <div className="flex flex-col gap-2">
        <div className="flex gap-1.5">
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); search(); } }}
            placeholder="Search by name or mobile…"
            autoFocus
          />
          <Button type="button" variant="secondary" onClick={search} disabled={searching}>{searching ? "…" : "Find"}</Button>
        </div>

        <div className="max-h-[46vh] overflow-auto rounded-md border border-line">
          {rows.length === 0 ? (
            <p className="px-3 py-8 text-center text-[13px] text-ink-soft">Search for the shops to add.</p>
          ) : (
            <table className="dt">
              <tbody>
                {rows.map((r) => {
                  const already = have.has(r.contactId);
                  const on = !!picked[r.contactId];
                  return (
                    <tr key={r.contactId} className={already ? "opacity-50" : ""}>
                      <td className="w-8">
                        <input type="checkbox" className="h-4 w-4 accent-brand" disabled={already} checked={on}
                          onChange={() => setPicked((p) => { const n = { ...p }; if (on) delete n[r.contactId]; else n[r.contactId] = r; return n; })} />
                      </td>
                      <td><span className="font-medium">{r.name}</span>{r.mobile && <span className="ml-1.5 text-[11.5px] text-ink-soft"><PhoneText value={r.mobile} /></span>}{already && <span className="ml-1.5 text-[11px] text-ink-soft">already on this round</span>}</td>
                      <td className={`num ${Number(r.due) > 0.005 ? "font-semibold text-red-700" : "text-ink-soft"}`}>{Number(r.due) > 0.005 ? fmt(r.due, sym) : "—"}</td>
                      <td className="text-[12px]">{r.latitude ? <span className="text-accent">pinned</span> : <span className="text-accent-2">no pin</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="flex items-center justify-end gap-1.5">
          <span className="mr-auto text-[12px] text-ink-soft">{Object.keys(picked).length} selected</span>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="button" onClick={() => onAdd(Object.values(picked))} disabled={!Object.keys(picked).length}>Add to round</Button>
        </div>
      </div>
    </Modal>
  );
}
