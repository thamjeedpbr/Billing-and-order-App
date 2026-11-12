"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt, nowLocal } from "@/components/documents/money";
import { setStops, setStopLocation } from "@/lib/services/lanes";
import { settleContact } from "@/lib/services/ledger";
import { distanceTo, formatDistance, hasCoords, myPosition, positionIfAllowed } from "@/lib/geo";
import type { LaneStopRow } from "@/lib/services/lanes";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { GripIcon, useDragOrder } from "@/lib/use-drag-order";
import { LaneMap } from "@/components/lanes/LaneMap";
import { PhoneText } from "@/components/phone/PhoneText";

type Opt = { id: number; name: string };

/**
 * The stops on a lane, in visit order — the office's view of the round: who is on it, what they owe, whether they can
 * be navigated to, and when they were last called on. Collecting here is the ordinary "receive payment": it is not
 * pinned to a trip, because money also arrives when nobody is driving.
 */
export function LaneStops({ laneId, stops: initial, sym, methods, accounts, canEdit, canSetLocation, canSell }: {
  laneId: number;
  stops: LaneStopRow[];
  sym: string;
  methods: Array<Opt & { kind: string; defaultAccountId: number | null }>;
  accounts: Opt[];
  canEdit: boolean;
  canSetLocation: boolean;
  canSell: boolean;
}) {
  const tz = useTimeZone();
  const router = useRouter();
  const [order, setOrder] = useState(initial);
  const [dirty, setDirty] = useState(false);
  const [saving, start] = useTransition();
  const [me, setMe] = useState<{ lat: number; lng: number } | null>(null);
  const [sheet, setSheet] = useState<{ kind: "collect" | "location"; stop: LaneStopRow } | null>(null);

  // A fresh server list replaces the draft; done during render (not an effect) so there is no stale frame.
  const [seen, setSeen] = useState(initial);
  if (seen !== initial) { setSeen(initial); setOrder(initial); setDirty(false); }
  useEffect(() => { positionIfAllowed().then((p) => p && setMe(p)); }, []);

  // Reordering is a draft until it is saved: the round is what the van drives, so it does not change under a rep
  // mid-drag. The grip drags; the arrows do the same for keyboard.
  const drag = useDragOrder(order, (next) => { setOrder(next); setDirty(true); }, (s) => s.contactId);

  // Clicking a pin highlights its row and vice versa, so the map and the list are one thing.
  const [active, setActive] = useState<number | null>(null);
  const focusRow = (contactId: number) => {
    setActive(contactId);
    document.getElementById(`stop-${contactId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const saveOrder = () => start(async () => {
    const r = await setStops({ laneId, contactIds: order.map((s) => s.contactId) });
    if (r.ok) { toast("Visit order saved"); setDirty(false); router.refresh(); } else toast(r.error.message, "error");
  });

  const owed = useMemo(() => order.reduce((a, s) => a + Math.max(0, Number(s.due)), 0), [order]);

  if (!order.length) {
    return (
      <div className="rounded-md border border-dashed border-line bg-white p-8 text-center">
        <p className="font-semibold text-ink">No stops on this round yet</p>
        <p className="mt-1 text-[12px] text-ink-soft">Add the shops this lane visits, in the order the van drives them.</p>
        {canEdit && <Link href={`/lanes/${laneId}/edit`} className="mt-3 inline-flex h-[30px] items-center rounded-md border border-brand-2 bg-brand px-3 text-[13px] font-semibold text-white hover:bg-brand-2">Add stops</Link>}
      </div>
    );
  }

  return (<>
    <div className="mb-3">
      <LaneMap
        stops={order.map((s) => ({ contactId: s.contactId, name: s.name, latitude: s.latitude, longitude: s.longitude }))}
        height={320}
        activeId={active}
        onPickStop={focusRow}
      />
    </div>

    <div className="overflow-hidden rounded-md border border-line bg-white shadow-[var(--shadow)]">
      <div className="flex flex-wrap items-center gap-2 border-b border-line-soft bg-zebra px-3 py-1.5">
        <span className="text-[12px] font-semibold text-ink-soft">Stops{canEdit ? " — drag the grip to reorder" : ", in visit order"}</span>
        <span className="flex-1" />
        {dirty && <><span className="text-[11.5px] text-accent-2">Order changed</span><Button type="button" onClick={saveOrder} disabled={saving}>{saving ? "Saving…" : "Save order"}</Button></>}
        <span className="text-[11.5px] text-ink-soft">Owed {fmt(owed, sym)}</span>
      </div>

      <table className="dt">
        <thead><tr>{canEdit && <th className="w-6" />}<th className="w-8">#</th><th>Shop</th><th>Last visit</th><th className="num">Due</th><th className="act">Actions</th></tr></thead>
        <tbody>
          {order.map((s, i) => {
            const d = distanceTo(me, s);
            const due = Number(s.due);
            const limit = s.creditLimit == null ? null : Number(s.creditLimit);
            return (
              <tr
                key={s.contactId}
                id={`stop-${s.contactId}`}
                {...(canEdit ? drag.rowProps(i) : {})}
                onMouseEnter={() => setActive(s.contactId)}
                className={drag.dragging === s.contactId ? "opacity-40" : active === s.contactId ? "bg-brand-soft" : drag.over === s.contactId ? "bg-sel" : undefined}
              >
                {canEdit && <td className="text-ink-soft"><span {...drag.handleProps(i)} className="inline-flex cursor-grab active:cursor-grabbing"><GripIcon /></span></td>}
                <td className="num text-ink-soft">{i + 1}</td>
                <td>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Link href={`/contacts/${s.contactId}`} className="font-medium text-brand hover:underline">{s.name}</Link>
                    {d != null && d <= 500 && <Badge tone="green">{formatDistance(d)}</Badge>}
                    {!hasCoords(s) && <span className="text-[11px] text-accent-2">no map pin</span>}
                    {limit != null && limit > 0 && due > limit && <Badge tone="red">over credit limit</Badge>}
                  </div>
                  <div className="text-[11.5px] text-ink-soft">
                    <PhoneText value={s.mobile} fallback="—" />{s.address ? ` · ${s.address}` : ""}{s.note ? ` · ${s.note}` : ""}
                  </div>
                </td>
                <td className="whitespace-nowrap text-[12px] text-ink-soft">{s.lastVisitedAt ? fmtDate(s.lastVisitedAt, tz) : "never"}</td>
                <td className={`num font-semibold ${due > 0.005 ? "text-red-700" : due < -0.005 ? "text-accent" : ""}`}>
                  {due > 0.005 ? fmt(due, sym) : due < -0.005 ? `${fmt(-due, sym)} cr` : "—"}
                </td>
                <td className="act">
                  <span className="inline-flex items-center gap-1">
                    {canEdit && <>
                      <IconBtn title="Move up" onClick={() => drag.moveBy(i, -1)} disabled={i === 0}>↑</IconBtn>
                      <IconBtn title="Move down" onClick={() => drag.moveBy(i, 1)} disabled={i === order.length - 1}>↓</IconBtn>
                    </>}
                    {canSetLocation && <IconBtn title={hasCoords(s) ? "Update the map pin" : "Set the map pin"} onClick={() => setSheet({ kind: "location", stop: s })}>{hasCoords(s) ? "📍" : "📌"}</IconBtn>}
                    {canSell && <Link href={`/sales/new?contactId=${s.contactId}&laneId=${laneId}`} className="inline-flex h-7 items-center rounded-md border border-line px-2 text-[12px] font-semibold hover:bg-zebra">Sale</Link>}
                    <Button type="button" variant="money" className="!h-7 !px-2 !text-[12px]" onClick={() => setSheet({ kind: "collect", stop: s })}>Collect</Button>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {sheet?.kind === "collect" && <CollectDue stop={sheet.stop} methods={methods} accounts={accounts} sym={sym} onClose={() => setSheet(null)} onDone={() => { setSheet(null); router.refresh(); }} />}
      {sheet?.kind === "location" && <PinSheet stop={sheet.stop} onClose={() => setSheet(null)} onDone={() => { setSheet(null); router.refresh(); }} />}
    </div>
  </>);
}

function IconBtn({ title, onClick, disabled, children }: { title: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return <button type="button" title={title} onClick={onClick} disabled={disabled} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-soft hover:bg-sel disabled:opacity-30">{children}</button>;
}

/** Off-trip collection: the same oldest-first allocation as the counter, with no lane/trip stamp on it. */
function CollectDue({ stop, methods, accounts, sym, onClose, onDone }: {
  stop: LaneStopRow; methods: Array<Opt & { kind: string; defaultAccountId: number | null }>; accounts: Opt[]; sym: string; onClose: () => void; onDone: () => void;
}) {
  const due = Math.max(0, Number(stop.due));
  const [amount, setAmount] = useState(due > 0 ? due.toFixed(2) : "");
  const [methodId, setMethodId] = useState(methods.find((m) => m.kind === "cash")?.id ?? methods[0]?.id ?? 0);
  const [accountId, setAccountId] = useState<number | "">(methods.find((m) => m.kind === "cash")?.defaultAccountId ?? "");
  const [now] = useState(nowLocal);
  const [pending, start] = useTransition();
  const amt = Number(amount || 0);

  return (
    <Modal title={`Receive from ${stop.name}`} onClose={onClose} width="w-[420px]">
      <form className="flex flex-col gap-2" onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        start(async () => {
          const r = await settleContact({
            contactId: stop.contactId, direction: "in", amount: amt, paymentMethodId: methodId,
            accountId: accountId === "" ? null : accountId, paidAt: String(fd.get("paidAt")),
            referenceNo: String(fd.get("referenceNo") || "") || null, note: null, allocations: null,
          });
          if (r.ok) { toast(`Received ${fmt(amt, sym)}${Number(r.data.unallocated) > 0.005 ? ` (${fmt(r.data.unallocated, sym)} kept as advance)` : ""}`); onDone(); }
          else toast(r.error.message, "error");
        });
      }}>
        <div className="rounded-md border border-line bg-zebra px-3 py-2 text-[13px]">
          {due > 0.005 ? <>Owes <span className="font-semibold text-red-700">{fmt(due, sym)}</span> — settled oldest bill first.</> : "Nothing owed; this will be held as an advance."}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Amount" required><Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" autoFocus onFocus={(e) => e.target.select()} className="text-right font-semibold tabular-nums" /></Field>
          <Field label="Date" required><Input type="datetime-local" name="paidAt" defaultValue={now} /></Field>
          <Field label="Paid by" required>
            <Select value={methodId} onChange={(e) => { const id = Number(e.target.value); setMethodId(id); setAccountId(methods.find((m) => m.id === id)?.defaultAccountId ?? ""); }}>
              {methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          </Field>
          <Field label="Into account">
            <Select value={accountId} onChange={(e) => setAccountId(e.target.value === "" ? "" : Number(e.target.value))}>
              <option value="">—</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Reference"><Input name="referenceNo" /></Field>
        <div className="flex justify-end gap-1.5">
          <Button type="button" variant="secondary" onClick={onClose} hotkey="Esc">Cancel</Button>
          <Button type="submit" variant="money" disabled={pending || amt <= 0} hotkey="Enter">{pending ? "Saving…" : "Record"}</Button>
        </div>
      </form>
    </Modal>
  );
}

function PinSheet({ stop, onClose, onDone }: { stop: LaneStopRow; onClose: () => void; onDone: () => void }) {
  const [lat, setLat] = useState(stop.latitude ?? "");
  const [lng, setLng] = useState(stop.longitude ?? "");
  const [pending, start] = useTransition();
  return (
    <Modal title={`Map pin for ${stop.name}`} onClose={onClose} width="w-[420px]">
      <form className="flex flex-col gap-2" onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await setStopLocation({ contactId: stop.contactId, latitude: lat === "" ? null : Number(lat), longitude: lng === "" ? null : Number(lng) });
          if (r.ok) { toast("Location saved on the customer"); onDone(); } else toast(r.error.message, "error");
        });
      }}>
        <p className="text-[12.5px] text-ink-soft">Saved on the customer, so the pin is shared with every other screen. Paste a pair from Google Maps, or use your own position when you are there.</p>
        <Button type="button" variant="secondary" onClick={async () => { const p = await myPosition(); if (p) { setLat(p.lat.toFixed(7)); setLng(p.lng.toFixed(7)); } else toast("Could not read your location.", "error"); }}>Use where I am</Button>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Latitude"><Input value={lat} onChange={(e) => setLat(e.target.value)} inputMode="decimal" /></Field>
          <Field label="Longitude"><Input value={lng} onChange={(e) => setLng(e.target.value)} inputMode="decimal" /></Field>
        </div>
        <div className="flex justify-end gap-1.5">
          <Button type="button" variant="secondary" onClick={() => { setLat(""); setLng(""); }}>Clear</Button>
          <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save pin"}</Button>
        </div>
      </form>
    </Modal>
  );
}
