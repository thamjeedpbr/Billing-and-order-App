"use client";
import { MultiPayField, splitProblem, type SplitLine } from "@/components/payments/MultiPay";
import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt, nowLocal } from "@/components/documents/money";
import { setStops, setStopLocation } from "@/lib/services/lanes";
import { settleContact, settleContactSplit } from "@/lib/services/ledger";
import { distanceTo, firstPinned, hasCoords, myPosition, nearestOf, positionIfAllowed } from "@/lib/geo";
import { BillSavedStrip, NearestBanner, StopAction, StopCard, StopMoreSheet, useStopFocus } from "@/components/lanes/StopParts";
import type { LaneStopRow } from "@/lib/services/lanes";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { GripIcon, useDragOrder } from "@/lib/use-drag-order";
import { LaneMap } from "@/components/lanes/LaneMap";
import { LocationSheet } from "@/components/lanes/LocationPicker";

type Opt = { id: number; name: string };

/**
 * The stops on a lane, in visit order — the office's view of the round: who is on it, what they owe, whether they can
 * be navigated to, and when they were last called on. Collecting here is the ordinary "receive payment": it is not
 * pinned to a trip, because money also arrives when nobody is driving.
 */
export function LaneStops({ laneId, stops: initial, sym, methods, accounts, canEdit, canSetLocation, canSell, businessName, focusId = null, tripId = null }: {
  laneId: number;
  stops: LaneStopRow[];
  sym: string;
  methods: Array<Opt & { kind: string; defaultAccountId: number | null }>;
  accounts: Opt[];
  canEdit: boolean;
  canSetLocation: boolean;
  canSell: boolean;
  businessName: string;
  /** `?focus=<contactId>`: scroll to and flash this stop on open */
  focusId?: number | null;
  /** the rep's running trip on this lane, so a sale from here is stamped with it */
  tripId?: number | null;
}) {
  const tz = useTimeZone();
  const router = useRouter();
  const [order, setOrder] = useState(initial);
  const [dirty, setDirty] = useState(false);
  const [saving, start] = useTransition();
  const [me, setMe] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [sheet, setSheet] = useState<{ kind: "collect" | "location" | "more"; stop: LaneStopRow } | null>(null);

  // A fresh server list replaces the draft; done during render (not an effect) so there is no stale frame.
  const [seen, setSeen] = useState(initial);
  if (seen !== initial) { setSeen(initial); setOrder(initial); setDirty(false); }
  // Only reuse a permission already granted: a cold prompt on every open is what gets location blocked for good.
  useEffect(() => { positionIfAllowed().then((p) => p && setMe(p)); }, []);
  const locate = async () => {
    setLocating(true);
    const p = await myPosition();
    setLocating(false);
    if (p) setMe(p); else toast("Could not read your location — check that location is on for this site.", "error");
  };

  // Reordering is a draft until it is saved: the round is what the van drives, so it does not change under a rep
  // mid-drag. The grip drags; the arrows do the same for keyboard and for touch screens, where drag does not fire.
  const drag = useDragOrder(order, (next) => { setOrder(next); setDirty(true); }, (s) => s.contactId);

  // Clicking a pin highlights its card and vice versa, so the map and the list are one thing.
  const [active, setActive] = useState<number | null>(null);
  const focusRow = (contactId: number) => {
    setActive(contactId);
    document.getElementById(`stop-${contactId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  const flash = useStopFocus(order, me, focusId);

  const nearest = useMemo(() => {
    const n = nearestOf(me, order);
    return n && n.d <= 500 ? n : null;
  }, [me, order]);

  const saveOrder = () => start(async () => {
    const r = await setStops({ laneId, contactIds: order.map((s) => s.contactId) });
    if (r.ok) { toast("Visit order saved"); setDirty(false); router.refresh(); } else toast(r.error.message, "error");
  });

  const owed = useMemo(() => order.reduce((a, s) => a + Math.max(0, Number(s.due)), 0), [order]);
  const saleHref = (contactId: number) => `/sales/new?contactId=${contactId}&laneId=${laneId}${tripId ? `&tripId=${tripId}` : ""}`;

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

    <div className="mb-2 empty:hidden"><BillSavedStrip /></div>
    {nearest && (
      <div className="mb-2">
        <NearestBanner name={nearest.stop.name} distanceM={nearest.d} onShow={() => focusRow(nearest.stop.contactId)} actions={<>
          {canSell && <StopAction label="Sale" icon="🧾" tone="brand" href={saleHref(nearest.stop.contactId)} />}
          <StopAction label="Collect" icon="₹" tone="money" onClick={() => setSheet({ kind: "collect", stop: nearest.stop })} />
        </>} />
      </div>
    )}

    <div className="mb-1.5 flex flex-wrap items-center gap-2 rounded-md border border-line bg-zebra px-3 py-1.5">
      <span className="text-[12px] font-semibold text-ink-soft">{order.length} stops{canEdit ? <span className="max-sm:hidden"> — drag the grip to reorder</span> : ""}</span>
      <button type="button" onClick={locate} disabled={locating} className="text-[12px] font-semibold text-brand hover:underline disabled:opacity-50">{locating ? "Finding you…" : me ? "◎ Update my spot" : "◎ Show nearby"}</button>
      <span className="flex-1" />
      {dirty && <><span className="text-[11.5px] text-accent-2">Order changed</span><Button type="button" onClick={saveOrder} disabled={saving}>{saving ? "Saving…" : "Save order"}</Button></>}
      <span className="text-[11.5px] text-ink-soft">Owed {fmt(owed, sym)}</span>
    </div>

    <ul className="flex flex-col gap-1.5 pb-24">
      {order.map((s, i) => (
        <li
          key={s.contactId}
          {...(canEdit ? drag.rowProps(i) : {})}
          onMouseEnter={() => setActive(s.contactId)}
          className={drag.dragging === s.contactId ? "opacity-40" : drag.over === s.contactId ? "rounded-md bg-sel" : undefined}
        >
          <StopCard
            stop={s} index={i} sym={sym}
            distanceM={distanceTo(me, s)}
            active={active === s.contactId}
            flash={flash === s.contactId}
            lead={canEdit && (
              <span className="flex flex-col items-center text-ink-soft">
                <span {...drag.handleProps(i)} className="inline-flex cursor-grab py-0.5 active:cursor-grabbing max-sm:hidden"><GripIcon /></span>
                <IconBtn title="Move up" onClick={() => drag.moveBy(i, -1)} disabled={i === 0}>↑</IconBtn>
                <IconBtn title="Move down" onClick={() => drag.moveBy(i, 1)} disabled={i === order.length - 1}>↓</IconBtn>
              </span>
            )}
            meta={<>
              <span className="text-[11.5px] text-ink-soft">· last visit {s.lastVisitedAt ? fmtDate(s.lastVisitedAt, tz) : "never"}</span>
              {s.note && <span className="text-[11.5px] text-ink-soft">· {s.note}</span>}
            </>}
            actions={<>
              <StopAction label="Collect" icon="₹" tone="money" onClick={() => setSheet({ kind: "collect", stop: s })} />
              {canSell && <StopAction label="Sale" icon="🧾" tone="brand" href={saleHref(s.contactId)} />}
              <StopAction label="More" icon="⋯" onClick={() => setSheet({ kind: "more", stop: s })} />
            </>}
          />
        </li>
      ))}
    </ul>

    {sheet?.kind === "collect" && <CollectDue stop={sheet.stop} methods={methods} accounts={accounts} sym={sym} onClose={() => setSheet(null)} onDone={() => { setSheet(null); router.refresh(); }} />}
    {sheet?.kind === "location" && <PinSheet stop={sheet.stop} near={firstPinned(order)} onClose={() => setSheet(null)} onDone={() => { setSheet(null); router.refresh(); }} />}
    {sheet?.kind === "more" && (
      <StopMoreSheet
        stop={sheet.stop} sym={sym} businessName={businessName} onClose={() => setSheet(null)}
        extra={[{ label: hasCoords(sheet.stop) ? "Move the map pin…" : "Set the map pin…", onClick: () => setSheet({ kind: "location", stop: sheet.stop }), hidden: !canSetLocation }]}
      />
    )}
  </>);
}

function IconBtn({ title, onClick, disabled, children }: { title: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return <button type="button" title={title} aria-label={title} onClick={onClick} disabled={disabled} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-soft hover:bg-sel disabled:opacity-30">{children}</button>;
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
  const [split, setSplit] = useState<SplitLine[] | null>(null); // Multi-pay
  const [pending, start] = useTransition();
  const amt = Number(amount || 0);

  return (
    <Modal title={`Receive from ${stop.name}`} onClose={onClose} width="w-[420px]">
      <form className="flex flex-col gap-2" onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        start(async () => {
          const r = split ? await settleContactSplit({ contactId: stop.contactId, direction: "in", paidAt: String(fd.get("paidAt")), note: null, lines: split }) : await settleContact({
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
          {!split && <Field label="Paid by" required>
            <Select value={methodId} onChange={(e) => { const id = Number(e.target.value); setMethodId(id); setAccountId(methods.find((m) => m.id === id)?.defaultAccountId ?? ""); }}>
              {methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          </Field>}
          {!split && <Field label="Into account">
            <Select value={accountId} onChange={(e) => setAccountId(e.target.value === "" ? "" : Number(e.target.value))}>
              <option value="">—</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>}
        </div>
        <MultiPayField split={split} total={String(amt || 0)} sym={sym} methods={methods} accounts={accounts} onSplit={(l, sum) => { setSplit(l); if (l && !(amt > 0)) setAmount(sum); }} />
        {!split && <Field label="Reference"><Input name="referenceNo" /></Field>}
        <div className="flex justify-end gap-1.5">
          <Button type="button" variant="secondary" onClick={onClose} hotkey="Esc">Cancel</Button>
          <Button type="submit" variant="money" disabled={pending || amt <= 0 || !!splitProblem(split, amt, sym)} hotkey="Enter">{pending ? "Saving…" : "Record"}</Button>
        </div>
      </form>
    </Modal>
  );
}

function PinSheet({ stop, near, onClose, onDone }: { stop: LaneStopRow; near: { lat: number; lng: number } | null; onClose: () => void; onDone: () => void }) {
  return (
    <LocationSheet
      title={`Map pin for ${stop.name}`}
      initial={hasCoords(stop) ? { lat: Number(stop.latitude), lng: Number(stop.longitude) } : null}
      near={near}
      note="Saved on the customer, so every screen shares it. Tap the map, search the shop, paste a Google Maps link, or use where you are when you are standing there."
      onClose={onClose}
      onSave={async (v) => {
        const r = await setStopLocation({ contactId: stop.contactId, latitude: v?.lat ?? null, longitude: v?.lng ?? null });
        if (!r.ok) return r.error.message;
        toast(v ? "Location saved on the customer" : "Pin cleared"); onDone(); return null;
      }}
    />
  );
}
