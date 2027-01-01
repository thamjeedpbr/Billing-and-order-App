"use client";
import { MultiPayField, splitProblem, type SplitLine } from "@/components/payments/MultiPay";
import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button, Field, Input, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { collectAtStop, endTrip, markStop } from "@/lib/services/trips";
import { nearbyCustomers, setStopLocation } from "@/lib/services/lanes";
import { RouteLauncher } from "@/components/lanes/RouteLauncher";
import { LaneMap } from "@/components/lanes/LaneMap";
import { LocationSheet as PinPicker } from "@/components/lanes/LocationPicker";
import { distanceTo, firstPinned, formatDistance, hasCoords, myPosition, positionIfAllowed } from "@/lib/geo";
import { BillSavedStrip, NearestBanner, StopAction, StopCard, StopMoreSheet, useStopFocus } from "@/components/lanes/StopParts";
import type { TripStopRow } from "@/lib/services/trips";
import { PhoneText } from "@/components/phone/PhoneText";

type Opt = { id: number; name: string };
type Figures = { salesCount: number; salesTotal: string; collected: string; visited: number; skipped: number; byMethod: Array<{ method: string; amount: string }> };

const SKIP_REASONS = ["Shop closed", "No cash today", "Nothing needed", "Owner not in", "Could not find the shop"];
const NEARBY_M = 500;

/**
 * Working a round (modules/lanes-field-sales.md §Trip execution).
 *
 * The screen is built for one thumb in a van: the stop list is the page, each stop opens Collect or a new sale, and
 * "nearby" is a hint rather than a filter — a rep standing outside a shop should see it first without losing the
 * order the round is meant to be walked in.
 */
export function TripScreen({ trip, stops: initialStops, figures, lane, repName, methods, accounts, sym, isMine, canSell, canCollect, canSetLocation, canEnd = true, businessName, focusId = null }: {
  canEnd?: boolean;
  businessName: string;
  focusId?: number | null;
  trip: { id: number; laneId: number; tripDate: string; status: string; startedAt: string | null; endedAt: string | null; notes: string | null };
  stops: TripStopRow[];
  figures: Figures;
  lane: { id: number; name: string; code: string | null } | null;
  repName: string;
  methods: Array<Opt & { kind: string; defaultAccountId: number | null }>;
  accounts: Opt[];
  sym: string;
  isMine: boolean;
  canSell: boolean;
  canCollect: boolean;
  canSetLocation: boolean;
}) {
  const router = useRouter();
  const stops = initialStops;
  const [me, setMe] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [sheet, setSheet] = useState<{ kind: "collect" | "skip" | "note" | "location" | "more"; stop: TripStopRow } | null>(null);
  const [ending, setEnding] = useState(false);
  const [nearby, setNearby] = useState(false);
  const [activeStop, setActiveStop] = useState<number | null>(null);

  // Only reuse a permission already granted: a cold prompt on every open is what gets location blocked for good.
  useEffect(() => { positionIfAllowed().then((p) => p && setMe(p)); }, []);

  const locate = async () => {
    setLocating(true);
    const p = await myPosition();
    setLocating(false);
    if (p) setMe(p); else toast("Could not read your location — check that location is on for this site.", "error");
  };

  const pending = stops.filter((s) => s.status === "pending");
  const done = stops.length - pending.length;

  const nearest = useMemo(() => {
    if (!me) return null;
    let best: { stop: TripStopRow; d: number } | null = null;
    for (const s of stops) {
      const d = distanceTo(me, s);
      if (d != null && d <= NEARBY_M && (!best || d < best.d)) best = { stop: s, d };
    }
    return best;
  }, [me, stops]);

  const live = trip.status === "in_progress";
  const flash = useStopFocus(stops, me, focusId);
  const [, startVisit] = useTransition();
  const visit = (stop: TripStopRow) => startVisit(async () => {
    const pos = await myPosition();
    const r = await markStop({ tripStopId: stop.id, status: "visited", skipReason: null, note: null, latitude: pos?.lat ?? null, longitude: pos?.lng ?? null });
    setSheet(null);
    if (r.ok) router.refresh(); else toast(r.error.message, "error");
  });
  const saleHref = (contactId: number) => `/sales/new?contactId=${contactId}&laneId=${trip.laneId}&tripId=${trip.id}`;

  return (
    <div className="flex flex-col gap-3">
      {/* Round header: whose round, how far through, and what has been taken so far. */}
      <div className="rounded-md border border-line bg-white shadow-[var(--shadow)]">
        <div className="flex flex-wrap items-center gap-2 border-b border-line-soft px-3 py-2">
          <Link href="/lanes" className="-ml-1 rounded-md p-1 text-ink-soft hover:bg-sel hover:text-ink" title="Back to lanes">←</Link>
          <div className="min-w-0">
            <h1 className="truncate text-[16px] font-semibold tracking-tight">{lane?.name ?? "Round"}</h1>
            <p className="text-[11.5px] text-ink-soft">{repName} · {trip.tripDate}{lane?.code ? ` · ${lane.code}` : ""}</p>
          </div>
          <span className="flex-1" />
          <Badge tone={live ? "green" : trip.status === "cancelled" ? "red" : "neutral"}>{live ? "round running" : trip.status}</Badge>
        </div>

        <div className="grid grid-cols-2 divide-x divide-line-soft sm:grid-cols-4">
          <Cell label="Collected" value={fmt(figures.collected, sym)} hint={figures.byMethod.map((m) => `${m.method} ${fmt(m.amount, sym)}`).join(" · ") || "nothing yet"} tone="green" />
          <Cell label="Sold" value={fmt(figures.salesTotal, sym)} hint={`${figures.salesCount} invoice${figures.salesCount === 1 ? "" : "s"}`} />
          <Cell label="Stops done" value={`${done} / ${stops.length}`} hint={figures.skipped ? `${figures.skipped} skipped` : "none skipped"} />
          <Cell label="Still to call on" value={pending.length} hint={pending.length ? pending[0]!.name : "round complete"} tone={pending.length ? "amber" : "green"} />
        </div>

        <div className="flex flex-wrap items-center gap-1.5 rounded-b-md bg-zebra px-2 py-1.5">
          <RouteLauncher laneId={trip.laneId} stops={stops.map((s) => ({ contactId: s.contactId, name: s.name, latitude: s.latitude, longitude: s.longitude }))} label="Open route in Maps" />
          <Button type="button" variant="secondary" onClick={locate} disabled={locating}>{locating ? "Finding you…" : me ? "◎ Update my spot" : "◎ Show nearby"}</Button>
          <Button type="button" variant="secondary" onClick={() => setNearby(true)}>Near me, not on round</Button>
          <Link href={`/reports/lanes?laneIds=${trip.laneId}`} className="inline-flex h-[30px] items-center rounded-md border border-line bg-white px-3 text-[13px] font-semibold hover:bg-zebra max-sm:hidden">Lane report</Link>
          <span className="flex-1" />
          {isMine && live && canEnd && <Button type="button" variant="money" onClick={() => setEnding(true)} className="max-sm:hidden">End round &amp; hand over</Button>}
        </div>
      </div>

      {/* The round on a map. A pin taps through to its row, which is how a rep finds the shop they are standing at. */}
      <LaneMap
        stops={stops.map((s) => ({ contactId: s.contactId, name: s.name, latitude: s.latitude, longitude: s.longitude }))}
        height={300}
        activeId={activeStop}
        onPickStop={(contactId) => {
          setActiveStop(contactId);
          document.getElementById(`stop-${contactId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
        }}
      />

      <BillSavedStrip />
      {nearest && (
        <NearestBanner name={nearest.stop.name} distanceM={nearest.d} onShow={() => { setActiveStop(nearest.stop.contactId); document.getElementById(`stop-${nearest.stop.contactId}`)?.scrollIntoView({ behavior: "smooth", block: "center" }); }}
          actions={live && isMine && <>
            {canSell && <StopAction label="Sale" icon="🧾" tone="brand" href={saleHref(nearest.stop.contactId)} />}
            {canCollect && <StopAction label="Collect" icon="₹" tone="money" onClick={() => setSheet({ kind: "collect", stop: nearest.stop })} />}
          </>}
        />
      )}

      <ul className="flex flex-col gap-1.5 sm:pb-24">
        {stops.map((s, i) => (
          <li key={s.id} onMouseEnter={() => setActiveStop(s.contactId)}>
            <StopCard
              stop={s} index={i} sym={sym}
              status={s.status as "pending" | "visited" | "skipped"}
              distanceM={distanceTo(me, s)}
              active={activeStop === s.contactId}
              flash={flash === s.contactId}
              dim={s.status !== "pending"}
              meta={<>
                {Number(s.collectedHere) > 0.005 && <span className="text-accent">· took {fmt(s.collectedHere, sym)} here</span>}
                {Number(s.soldHere) > 0.005 && <span className="text-ink-soft">· sold {fmt(s.soldHere, sym)}</span>}
                {s.status === "skipped" && s.skipReason && <span className="text-ink-soft">· skipped: {s.skipReason}</span>}
                {s.note && <span className="text-ink-soft">· {s.note}</span>}
              </>}
              actions={<>
                {live && isMine && canCollect && <StopAction label="Collect" icon="₹" tone="money" onClick={() => setSheet({ kind: "collect", stop: s })} />}
                {live && isMine && canSell && <StopAction label="Sale" icon="🧾" tone="brand" href={saleHref(s.contactId)} />}
                <StopAction label="More" icon="⋯" onClick={() => setSheet({ kind: "more", stop: s })} />
              </>}
            />
          </li>
        ))}
      </ul>

      {/* On a phone the hand-over sits in reach of the thumb instead of in the header. */}
      {isMine && live && canEnd && (
        <div className="sticky bottom-0 z-[5] -mx-3 -mb-3 border-t border-line bg-white/95 px-3 py-2 backdrop-blur sm:hidden">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1 text-[12px] leading-tight">
              <div className="font-semibold tabular-nums text-accent">{fmt(figures.collected, sym)} collected</div>
              <div className="text-ink-soft">{done} of {stops.length} stops done</div>
            </div>
            <Button type="button" variant="money" onClick={() => setEnding(true)} className="!h-11 !px-4">End round</Button>
          </div>
        </div>
      )}

      {sheet?.kind === "more" && (
        <StopMoreSheet
          stop={sheet.stop} sym={sym} businessName={businessName} onClose={() => setSheet(null)}
          extra={live && isMine ? [
            { label: "Mark visited (bought nothing)", onClick: () => visit(sheet.stop), hidden: sheet.stop.status === "visited" },
            { label: "Skip this stop…", onClick: () => setSheet({ kind: "skip", stop: sheet.stop }), hidden: sheet.stop.status === "skipped" },
            { label: "Add a note…", onClick: () => setSheet({ kind: "note", stop: sheet.stop }) },
            { label: hasCoords(sheet.stop) ? "Move the map pin…" : "Set the map pin…", onClick: () => setSheet({ kind: "location", stop: sheet.stop }), hidden: !canSetLocation },
          ] : [
            { label: hasCoords(sheet.stop) ? "Move the map pin…" : "Set the map pin…", onClick: () => setSheet({ kind: "location", stop: sheet.stop }), hidden: !canSetLocation },
          ]}
        />
      )}
      {sheet?.kind === "collect" && <CollectSheet stop={sheet.stop} methods={methods} accounts={accounts} sym={sym} onClose={() => setSheet(null)} onDone={() => { setSheet(null); router.refresh(); }} />}
      {sheet?.kind === "skip" && <SkipSheet stop={sheet.stop} onClose={() => setSheet(null)} onDone={() => { setSheet(null); router.refresh(); }} />}
      {sheet?.kind === "note" && <NoteSheet stop={sheet.stop} onClose={() => setSheet(null)} onDone={() => { setSheet(null); router.refresh(); }} />}
      {sheet?.kind === "location" && <LocationSheet stop={sheet.stop} near={firstPinned(stops)} onClose={() => setSheet(null)} onDone={() => { setSheet(null); router.refresh(); }} />}
      {nearby && <NearbySheet laneId={trip.laneId} tripId={trip.id} sym={sym} canSell={canSell} onClose={() => setNearby(false)} />}
      {ending && <EndSheet tripId={trip.id} figures={figures} pending={pending.length} sym={sym} onClose={() => setEnding(false)} />}
    </div>
  );
}

function Cell({ label, value, hint, tone = "neutral" }: { label: string; value: React.ReactNode; hint?: string; tone?: "neutral" | "green" | "amber" }) {
  const t = { neutral: "text-ink", green: "text-accent", amber: "text-accent-2" }[tone];
  return (
    <div className="px-3 py-2.5">
      <div className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">{label}</div>
      <div className={`mt-0.5 text-[18px] font-bold leading-none tabular-nums ${t}`}>{value}</div>
      {hint && <div className="mt-1 truncate text-[11px] text-ink-soft">{hint}</div>}
    </div>
  );
}

/**
 * Taking money at a stop. It is the same movement as "Receive payment" at the counter — allocated oldest-first, any
 * excess kept as advance — so the sheet only asks what the rep actually knows: how much, and how it was paid.
 */
function CollectSheet({ stop, methods, accounts, sym, onClose, onDone }: {
  stop: TripStopRow; methods: Array<Opt & { kind: string; defaultAccountId: number | null }>; accounts: Opt[]; sym: string; onClose: () => void; onDone: () => void;
}) {
  const due = Math.max(0, Number(stop.due));
  const [amount, setAmount] = useState(due > 0 ? due.toFixed(2) : "");
  const [methodId, setMethodId] = useState(methods.find((m) => m.kind === "cash")?.id ?? methods[0]?.id ?? 0);
  const [accountId, setAccountId] = useState<number | "">(methods.find((m) => m.kind === "cash")?.defaultAccountId ?? "");
  const [reference, setReference] = useState("");
  const [split, setSplit] = useState<SplitLine[] | null>(null); // Multi-pay
  const [pending, start] = useTransition();
  const amt = Number(amount || 0);

  const submit = () => start(async () => {
    const pos = await myPosition();
    const r = await collectAtStop({
      tripStopId: stop.id, amount: amt, split, paymentMethodId: methodId,
      accountId: accountId === "" ? null : accountId,
      referenceNo: reference.trim() || null, note: null,
      latitude: pos?.lat ?? null, longitude: pos?.lng ?? null,
    });
    if (r.ok) {
      toast(`Took ${fmt(amt, sym)} from ${stop.name}${Number(r.data.unallocated) > 0.005 ? ` — ${fmt(r.data.unallocated, sym)} kept as advance` : ""}`);
      onDone();
    } else toast(r.error.message, "error");
  });

  return (
    <Modal title={`Collect from ${stop.name}`} onClose={onClose} width="w-[440px]">
      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="rounded-md border border-line bg-zebra px-3 py-2 text-[13px]">
          {due > 0.005
            ? <>Owes <span className="font-semibold text-red-700">{fmt(due, sym)}</span>. Anything above that stays on account as advance.</>
            : <>Nothing owed right now — whatever is taken is kept as an advance against their next bill.</>}
        </div>

        <Field label="Amount" required>
          <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" autoFocus onFocus={(e) => e.target.select()} className="text-right text-[16px] font-semibold tabular-nums" />
        </Field>

        {due > 0.005 && (
          <div className="flex flex-wrap gap-1.5">
            <Button type="button" variant="secondary" onClick={() => setAmount(due.toFixed(2))}>Full {fmt(due, sym)}</Button>
            <Button type="button" variant="secondary" onClick={() => setAmount((due / 2).toFixed(2))}>Half</Button>
            {[100, 500, 1000, 2000].map((n) => <Button key={n} type="button" variant="secondary" onClick={() => setAmount(String(n))}>{sym}{n}</Button>)}
          </div>
        )}

        {!split && <div className="grid grid-cols-2 gap-2">
          <Field label="Paid by" required>
            <Select value={methodId} onChange={(e) => { const id = Number(e.target.value); setMethodId(id); setAccountId(methods.find((m) => m.id === id)?.defaultAccountId ?? ""); }}>
              {methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          </Field>
          <Field label="Into account">
            <Select value={accountId} onChange={(e) => setAccountId(e.target.value === "" ? "" : Number(e.target.value))}>
              <option value="">—</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
        </div>}
        <MultiPayField split={split} total={String(amt || 0)} sym={sym} methods={methods} accounts={accounts} onSplit={(l, sum) => { setSplit(l); if (l && !(amt > 0)) setAmount(sum); }} />
        {!split && <Field label="Reference" hint="UPI reference, cheque number — optional"><Input value={reference} onChange={(e) => setReference(e.target.value)} /></Field>}

        <div className="flex justify-end gap-1.5">
          <Button type="button" variant="secondary" onClick={onClose} hotkey="Esc">Cancel</Button>
          <Button type="submit" variant="money" disabled={pending || amt <= 0 || !methodId || !!splitProblem(split, amt, sym)} hotkey="Enter">{pending ? "Recording…" : `Take ${fmt(amt || 0, sym)}`}</Button>
        </div>
      </form>
    </Modal>
  );
}

function SkipSheet({ stop, onClose, onDone }: { stop: TripStopRow; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState(SKIP_REASONS[0]!);
  const [other, setOther] = useState("");
  const [pending, start] = useTransition();
  const finalReason = reason === "Other" ? other.trim() : reason;
  return (
    <Modal title={`Skip ${stop.name}`} onClose={onClose} width="w-[420px]">
      <form className="flex flex-col gap-2" onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const pos = await myPosition();
          const r = await markStop({ tripStopId: stop.id, status: "skipped", skipReason: finalReason, note: null, latitude: pos?.lat ?? null, longitude: pos?.lng ?? null });
          if (r.ok) { toast(`${stop.name} skipped`); onDone(); } else toast(r.error.message, "error");
        });
      }}>
        <p className="text-[12.5px] text-ink-soft">A skipped stop still counts as worked — the reason is what tells the office whether to send someone back.</p>
        <Field label="Why" required>
          <Select value={reason} onChange={(e) => setReason(e.target.value)}>
            {SKIP_REASONS.map((r) => <option key={r}>{r}</option>)}
            <option>Other</option>
          </Select>
        </Field>
        {reason === "Other" && <Field label="Reason" required><Input value={other} onChange={(e) => setOther(e.target.value)} autoFocus /></Field>}
        <div className="flex justify-end gap-1.5">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={pending || !finalReason}>{pending ? "Saving…" : "Skip stop"}</Button>
        </div>
      </form>
    </Modal>
  );
}

function NoteSheet({ stop, onClose, onDone }: { stop: TripStopRow; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState(stop.note ?? "");
  const [pending, start] = useTransition();
  return (
    <Modal title={`Note on ${stop.name}`} onClose={onClose} width="w-[420px]">
      <form className="flex flex-col gap-2" onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await markStop({ tripStopId: stop.id, status: stop.status as "pending" | "visited" | "skipped", skipReason: stop.skipReason, note: note.trim() || null, latitude: null, longitude: null });
          if (r.ok) { toast("Note saved"); onDone(); } else toast(r.error.message, "error");
        });
      }}>
        <Field label="Note" hint="Stays on this trip — e.g. &ldquo;pay next Tuesday&rdquo;, &ldquo;wants 5 kg next week&rdquo;">
          <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
        </Field>
        <div className="flex justify-end gap-1.5">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save note"}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** The pin is saved on the customer's address, so every other screen gets it too — a lane does not own locations. */
function LocationSheet({ stop, near, onClose, onDone }: { stop: TripStopRow; near: { lat: number; lng: number } | null; onClose: () => void; onDone: () => void }) {
  return (
    <PinPicker
      title={`Map pin for ${stop.name}`}
      initial={hasCoords(stop) ? { lat: Number(stop.latitude), lng: Number(stop.longitude) } : null}
      near={near}
      note={<>Stand at the shop door and tap &ldquo;Use where I am&rdquo; — that is the pin the route will navigate to. Or tap the map, or paste a Google Maps link.</>}
      onClose={onClose}
      onSave={async (v) => {
        const r = await setStopLocation({ contactId: stop.contactId, latitude: v?.lat ?? null, longitude: v?.lng ?? null });
        if (!r.ok) return r.error.message;
        toast(v ? "Location saved on the customer" : "Pin cleared"); onDone(); return null;
      }}
    />
  );
}

/**
 * Shops within walking distance that are **not** on this round — the rep is already there, so a call costs nothing.
 * Purely distance-based over every customer with a saved pin, exactly as Quikpair's `/lanes/nearby-customers` is.
 */
function NearbySheet({ laneId, tripId, sym, canSell, onClose }: { laneId: number; tripId: number; sym: string; canSell: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<Array<{ id: number; name: string; mobile: string | null; distanceM: number; due: string; onLane: boolean }> | null>(null);
  const [radius, setRadius] = useState(500);
  const [pending, start] = useTransition();
  const [problem, setProblem] = useState("");

  const look = (m: number) => start(async () => {
    setProblem("");
    const pos = await myPosition();
    if (!pos) { setProblem("Could not read your location — check that location is on for this site."); setRows([]); return; }
    const r = await nearbyCustomers({ latitude: pos.lat, longitude: pos.lng, radiusM: m, limit: 20, excludeLaneId: laneId });
    if (r.ok) setRows(r.data); else { setProblem(r.error.message); setRows([]); }
  });

  // Look once on open; a radius change goes through the buttons, not this effect.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { look(radius); }, []);

  return (
    <Modal title="Near me, not on this round" onClose={onClose} width="w-[520px]">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {[200, 500, 1000, 2000].map((m) => (
            <Button key={m} type="button" variant={radius === m ? "primary" : "secondary"} onClick={() => { setRadius(m); look(m); }}>
              {m < 1000 ? `${m} m` : `${m / 1000} km`}
            </Button>
          ))}
          <span className="ml-auto text-[11.5px] text-ink-soft">{pending ? "Looking…" : rows ? `${rows.length} found` : ""}</span>
        </div>

        {problem && <p className="rounded-md border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[12.5px] text-accent-2">{problem}</p>}

        <div className="max-h-[50vh] overflow-auto rounded-md border border-line">
          {!rows || rows.length === 0 ? (
            <p className="px-3 py-8 text-center text-[13px] text-ink-soft">{pending ? "Looking around you…" : "Nothing else within this distance."}</p>
          ) : (
            <table className="dt">
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <Link href={`/contacts/${c.id}`} className="font-medium text-brand hover:underline">{c.name}</Link>
                      <div className="text-[11.5px] text-ink-soft"><PhoneText value={c.mobile} fallback="—" /> · {formatDistance(c.distanceM)} away{c.onLane ? " · on another round" : ""}</div>
                    </td>
                    <td className={`num ${Number(c.due) > 0.005 ? "font-semibold text-red-700" : "text-ink-soft"}`}>{Number(c.due) > 0.005 ? fmt(c.due, sym) : "—"}</td>
                    <td className="act">
                      {canSell && <Link href={`/sales/new?contactId=${c.id}&laneId=${laneId}&tripId=${tripId}`} className="inline-flex h-7 items-center rounded-md border border-brand-2 bg-brand px-2 text-[12px] font-semibold text-white hover:bg-brand-2">Sale</Link>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <p className="text-[11.5px] text-ink-soft">Only shops with a saved map pin can show up here. Set one from a stop&rsquo;s menu while you are standing there.</p>
        <div className="flex justify-end"><Button type="button" variant="secondary" onClick={onClose}>Close</Button></div>
      </div>
    </Modal>
  );
}

/** Ending the round freezes the day sheet: this is what the rep hands over with the cash. */
function EndSheet({ tripId, figures, pending: pendingStops, sym, onClose }: { tripId: number; figures: Figures; pending: number; sym: string; onClose: () => void }) {
  const [notes, setNotes] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <Modal title="End round" onClose={onClose} width="w-[440px]">
      <form className="flex flex-col gap-2" onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await endTrip({ tripId, notes: notes.trim() || null });
          if (r.ok) { toast(`Round closed — ${fmt(r.data.collected, sym)} collected`); onClose(); router.refresh(); } else toast(r.error.message, "error");
        });
      }}>
        <div className="rounded-md border border-line bg-zebra p-3 text-[13px]">
          <div className="flex justify-between"><span className="text-ink-soft">Collected</span><span className="font-semibold tabular-nums text-accent">{fmt(figures.collected, sym)}</span></div>
          {figures.byMethod.map((m) => <div key={m.method} className="flex justify-between text-[11.5px] text-ink-soft"><span>· {m.method}</span><span className="tabular-nums">{fmt(m.amount, sym)}</span></div>)}
          <div className="mt-1 flex justify-between"><span className="text-ink-soft">Sold</span><span className="font-semibold tabular-nums">{fmt(figures.salesTotal, sym)}</span></div>
          <div className="flex justify-between"><span className="text-ink-soft">Stops visited / skipped</span><span className="tabular-nums">{figures.visited} / {figures.skipped}</span></div>
        </div>
        {pendingStops > 0 && (
          <div className="rounded-md border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[12.5px] text-accent-2">
            {pendingStops} stop{pendingStops === 1 ? "" : "s"} never called on. Ending now records them as not visited.
          </div>
        )}
        <Field label="Hand-over note" hint="Anything the office should know about today"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <div className="flex justify-end gap-1.5">
          <Button type="button" variant="secondary" onClick={onClose}>Not yet</Button>
          <Button type="submit" variant="money" disabled={pending}>{pending ? "Closing…" : "End round"}</Button>
        </div>
      </form>
    </Modal>
  );
}
