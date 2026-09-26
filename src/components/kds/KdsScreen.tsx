"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getKdsDataAction, updateLineStatusAction, bumpTicketAction, confirmLineQtyAction, recallLastBumpedAction, verifyStationPinAction, voidLineAction,
} from "@/lib/services/kitchen-actions";
import { Button, Input } from "@/components/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/toast";
import { useScale } from "./useScale";
import { useCoalesced, useLiveUpdates } from "@/lib/live-client";
import type { LiveChannel } from "@/lib/live";

type Ticket = Awaited<ReturnType<typeof getKdsDataAction>>["data"] extends (infer T)[] ? T : never;
type Line = Ticket["lines"][number];
type User = { name: string; exitHref: string | null; canVoid: boolean; locations: Array<{ id: number; name: string; stationId: number | null; current: boolean }> };
type Station = { id: number; name: string; code: string | null; color: string | null; requiresPin: boolean; escalationMinutes: number[] };

const fmtTime = (iso: string) => { const d = new Date(iso); const today = d.toDateString() === new Date().toDateString(); return d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) + (today ? "" : ` · ${d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" })}`); };
/** "Tomorrow 10:00 am" / "Sat 28 Sep 9:00 am" for an order due on a later day; null when it is for today (or unset). */
const forLater = (iso: string | null) => {
  if (!iso) return null;
  const d = new Date(iso), days = Math.round((new Date(d.toDateString()).getTime() - new Date(new Date().toDateString()).getTime()) / 86400000);
  if (days <= 0) return null;
  const time = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  return days === 1 ? `Tomorrow ${time}` : `${d.toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short" })} ${time}`;
};
const lineDone = (l: Line) => l.status === "ready" || l.status === "served" || l.status === "voided";
/** Weight confirmed, cutting in progress — waiting for "Complete". */
const lineWeighed = (l: Line) => l.status === "preparing" && l.confirmedQty != null;
const n = (v: string | number | null | undefined) => Number(v ?? 0);

/**
 * Cutter / kitchen station screen (kitchen-orders.md §4, §4b, §4c).
 * Left: the queue, oldest first. Right: the selected order — one big row per item where the cutter takes the
 * weight from the scale (or types it), confirms it, or cancels the item (with confirmation). Entering a weight
 * marks the item as started; confirming makes it ready; when every item is done the order is cleared ("Done").
 */
export function KdsScreen({ station, user }: { station: Station; user?: User | null }) {
  const [unlocked, setUnlocked] = useState(() => !station.requiresPin || (typeof window !== "undefined" && sessionStorage.getItem(`kds_unlocked_${station.id}`) === "true"));
  const [pin, setPin] = useState(""); const [pinError, setPinError] = useState("");
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [topic, setTopic] = useState<LiveChannel | null>(null);
  const known = useRef<Set<number>>(new Set());
  const first = useRef(true);

  const chime = useCallback(() => {
    if (!soundEnabled) return;
    try { const ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)(); const o = ctx.createOscillator(); const g = ctx.createGain(); o.connect(g); g.connect(ctx.destination); o.type = "sine"; o.frequency.setValueAtTime(880, ctx.currentTime); o.frequency.setValueAtTime(1175, ctx.currentTime + 0.15); g.gain.setValueAtTime(0.3, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.4); o.start(); o.stop(ctx.currentTime + 0.4); } catch { /* before user gesture */ }
  }, [soundEnabled]);

  const fetchTickets = useCallback(async () => {
    const res = await getKdsDataAction(station.id);
    // A PIN device whose 16 h cookie ran out (or whose PIN was changed) goes back to the PIN prompt — not a dead end.
    if (!res.ok && station.requiresPin && !user) { sessionStorage.removeItem(`kds_unlocked_${station.id}`); setUnlocked(false); setDenied(null); return; }
    setDenied(res.ok ? null : (res as { error?: string }).error ?? "Not allowed");
    if (res.ok && res.data) {
      setTopic((cur) => (cur?.topic === res.topic?.topic ? cur : res.topic));
      let fresh = false;
      for (const t of res.data) if (!known.current.has(t.id)) { known.current.add(t.id); fresh = true; }
      if (fresh && !first.current) chime();
      first.current = false;
      setTickets(res.data);
    }
    setLoading(false);
  }, [station.id, station.requiresPin, user, chime]);
  // Own action refresh + live ping for the same change → one request.
  const poll = useCoalesced(fetchTickets);

  useEffect(() => {
    if (!unlocked) return;
    const t0 = setTimeout(() => void poll(), 0);
    return () => clearTimeout(t0);
  }, [unlocked, poll]);
  // After the first load: refetch only when the counter / another station changes something at this location.
  useLiveUpdates(unlocked ? topic : null, () => void poll());

  // Keep a valid selection: the chosen ticket, else the oldest open one.
  const selected = useMemo(() => tickets.find((t) => t.id === selectedId) ?? tickets[0] ?? null, [tickets, selectedId]);

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault(); setPinError("");
    const r = await verifyStationPinAction(station.id, pin);
    if (r.ok) { setUnlocked(true); sessionStorage.setItem(`kds_unlocked_${station.id}`, "true"); } else setPinError(r.error || "Incorrect PIN");
  };
  const recall = async () => { const r = await recallLastBumpedAction(station.id); if (r.ok) { toast("Last cleared order is back"); void poll(); } else toast(r.error || "Nothing to recall", "error"); };
  const clearTicket = async (id: number) => {
    const r = await bumpTicketAction(id);
    if (!r.ok) { toast(r.error, "error"); void poll(); return; }
    setTickets((ts) => ts.filter((t) => t.id !== id)); setSelectedId(null); toast("Order cleared from this station");
  };

  if (!unlocked) return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-950 p-4 text-white">
      <form onSubmit={unlock} className="w-full max-w-sm rounded-xl border border-zinc-800 bg-zinc-900 p-6 text-center shadow-2xl">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-red-950 text-red-400">🔒</div>
        <h1 className="text-xl font-bold">{station.name}</h1><p className="mt-1 text-sm text-zinc-400">Enter the station PIN</p>
        <Input type="password" inputMode="numeric" autoFocus maxLength={8} value={pin} onChange={(e) => setPin(e.target.value)} placeholder="PIN" className="mt-4 !h-12 border-zinc-700 bg-zinc-950 text-center font-mono text-2xl tracking-widest text-white" />
        {pinError && <p className="mt-2 text-xs text-red-400">{pinError}</p>}
        <Button type="submit" className="mt-4 !h-11 w-full font-bold">Unlock</Button>
      </form>
    </div>
  );

  return (
    <div className="flex h-screen select-none flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-zinc-800 bg-zinc-900 px-4">
        <span className="flex h-8 items-center rounded-md px-3 text-xs font-bold uppercase tracking-wider shadow" style={{ backgroundColor: station.color || "#e11d48" }}>{station.code || station.name}</span>
        <span className="text-lg font-bold">{station.name}</span>
        <span className="flex items-center gap-1.5 text-xs text-zinc-400"><span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />Live</span>
        <span className="flex-1" />
        <span className="font-mono text-xs text-zinc-400">{tickets.length} waiting</span>
        <button onClick={recall} className="rounded border border-zinc-700 bg-zinc-800 px-3 py-1 text-xs font-semibold hover:bg-zinc-700" title="Bring back the last cleared order">↩ Undo clear</button>
        {user && user.locations.length > 1 && (
          <select aria-label="Location" value={user.locations.find((l) => l.current)?.id ?? ""} onChange={(e) => { const l = user.locations.find((x) => String(x.id) === e.target.value); if (l) window.location.href = l.stationId ? `/kds/${l.stationId}` : "/kds"; }} className="h-8 rounded border border-zinc-700 bg-zinc-800 px-2 text-xs font-medium text-zinc-100">
            {user.locations.map((l) => <option key={l.id} value={l.id}>{l.name}{l.stationId ? "" : " (no station)"}</option>)}
          </select>
        )}
        {user && <span className="flex items-center gap-2 border-l border-zinc-800 pl-3 text-xs text-zinc-400">{user.name}{user.exitHref && <a href={user.exitHref} className="rounded border border-zinc-700 px-2 py-1 text-zinc-300 hover:bg-zinc-800">Back to app</a>}<a href="/logout" className="rounded border border-zinc-700 px-2 py-1 text-zinc-300 hover:bg-zinc-800">Sign out</a></span>}
        <button onClick={() => setSoundEnabled(!soundEnabled)} className={`rounded border px-2.5 py-1 text-xs ${soundEnabled ? "border-zinc-700 bg-zinc-800" : "border-zinc-800 text-zinc-500"}`}>{soundEnabled ? "🔔" : "🔕"}</button>
      </header>

      {denied ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-zinc-400"><p className="text-lg font-semibold text-red-400">Access denied</p><p className="max-w-md text-sm">{denied}</p><a href={`/login?next=/kds/${station.id}`} className="mt-2 rounded bg-zinc-800 px-3 py-1.5 text-sm text-zinc-100 hover:bg-zinc-700">Sign in</a></div>
      ) : loading ? (
        <div className="flex flex-1 items-center justify-center text-zinc-500">Loading orders…</div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* Queue */}
          <aside className="flex w-72 shrink-0 flex-col border-r border-zinc-800 bg-zinc-900/60">
            <div className="border-b border-zinc-800 px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Orders — oldest first</div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {tickets.length === 0 && <p className="p-4 text-center text-sm text-zinc-500">No orders waiting.</p>}
              {tickets.map((t, i) => <QueueCard key={t.id} ticket={t} index={i + 1} active={selected?.id === t.id} escalation={station.escalationMinutes} onClick={() => setSelectedId(t.id)} />)}
            </div>
          </aside>
          {/* Work area */}
          <main className="min-w-0 flex-1 overflow-y-auto">
            {selected ? <WorkArea key={selected.id} ticket={selected} canVoid={!!user?.canVoid} onChanged={poll} onClear={() => clearTicket(selected.id)} /> : (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-zinc-600"><span className="text-4xl">🔪</span><p className="text-lg font-medium text-zinc-500">All clear — nothing to cut.</p><p className="text-xs">New orders from the counter appear here automatically.</p></div>
            )}
          </main>
        </div>
      )}
    </div>
  );
}

function useElapsed(iso: string) {
  const [secs, setSecs] = useState(0);
  useEffect(() => { const f = () => setSecs(Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000))); f(); const t = setInterval(f, 1000); return () => clearInterval(t); }, [iso]);
  return secs;
}

function QueueCard({ ticket, index, active, escalation, onClick }: { ticket: Ticket; index: number; active: boolean; escalation: number[]; onClick: () => void }) {
  const secs = useElapsed(ticket.createdAt); const mins = Math.floor(secs / 60);
  const done = ticket.lines.filter(lineDone).length, total = ticket.lines.length;
  const tone = done === total ? "border-emerald-700 bg-emerald-950/40" : mins >= (escalation[1] ?? 20) ? "border-red-800 bg-red-950/40" : mins >= (escalation[0] ?? 10) ? "border-amber-800 bg-amber-950/30" : "border-zinc-800 bg-zinc-900";
  return (
    <button onClick={onClick} className={`mb-2 w-full rounded-lg border p-2.5 text-left transition ${tone} ${active ? "ring-2 ring-sky-400" : "hover:border-zinc-600"}`}>
      <div className="flex items-baseline justify-between">
        <span className="text-2xl font-black tracking-tight">#{ticket.tokenNo ?? ticket.ticketNo}{ticket.paid && <span className="ml-2 align-middle rounded bg-sky-600 px-1.5 py-0.5 text-[10px] font-bold uppercase">Paid</span>}</span>
        <span className="font-mono text-xs text-zinc-300">{String(mins).padStart(2, "0")}:{String(secs % 60).padStart(2, "0")}</span>
      </div>
      <div className="mt-0.5 flex items-center justify-between text-[11px] text-zinc-400">
        <span>{index}. {ticket.orderType?.replace("_", " ") ?? "order"}{ticket.kind !== "new" ? ` · ${ticket.kind}` : ""}{forLater(ticket.promisedAt) && <span className="ml-1.5 rounded bg-amber-400 px-1 font-bold text-black">For {forLater(ticket.promisedAt)}</span>}</span>
        <span className="tabular-nums">{fmtTime(ticket.createdAt)}</span>
      </div>
      <div className="mt-1 truncate text-xs text-zinc-300">{ticket.lines.map((l) => `${n(l.quantity)} ${l.unit} ${l.productName}`).join(" · ")}</div>
      <div className="mt-1 text-[11px] font-semibold text-zinc-400">{done}/{total} ready{ticket.lines.some(lineWeighed) ? " · cutting" : ""}{ticket.customerName ? ` · ${ticket.customerName}` : ""}</div>
    </button>
  );
}

function WorkArea({ ticket, canVoid, onChanged, onClear }: { ticket: Ticket; canVoid: boolean; onChanged: () => void; onClear: () => void }) {
  const secs = useElapsed(ticket.createdAt);
  const scale = useScale();
  const [qty, setQty] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [cancel, setCancel] = useState<Line | null>(null);
  const started = useRef<Set<number>>(new Set());
  const allDone = ticket.lines.every(lineDone);
  // Keypad target: the line being weighed (tap an item to switch); defaults to the first pending weighable item.
  const [activeId, setActiveId] = useState<number | null>(null);
  const pending = ticket.lines.filter((l) => !lineDone(l) && !lineWeighed(l) && l.qtyEditable && !ticket.paid);
  const [reweigh, setReweigh] = useState<number | null>(null); // weighed line being corrected
  const reweighLine = ticket.lines.find((l) => l.id === reweigh && lineWeighed(l)) ?? null;
  const active = reweighLine ?? pending.find((l) => l.id === activeId) ?? pending[0] ?? null;
  const keyPress = (k: string) => {
    if (!active) return;
    const cur = qty[active.id] ?? "";
    if (k === "C") return onWeight(active, "");
    if (k === "⌫") return onWeight(active, cur.slice(0, -1));
    if (k === "." && cur.includes(".")) return;
    if (cur.replace(".", "").length >= 7) return;
    onWeight(active, k === "." && cur === "" ? "0." : cur + k);
  };

  // Typing/reading a weight = the cutter has started on that item.
  const onWeight = (l: Line, v: string) => {
    setQty((q) => ({ ...q, [l.id]: v }));
    if (l.status === "sent" && !started.current.has(l.id)) { started.current.add(l.id); void updateLineStatusAction(l.id, "preparing").then(onChanged); }
  };
  const confirm = async (l: Line) => {
    const v = qty[l.id] ?? String(n(l.quantity));
    if (!v || Number(v) <= 0) return toast("Enter the weight first", "error");
    setBusy(l.id);
    try {
      const r = await confirmLineQtyAction({ ticketLineId: l.id, actualQty: v });
      if (!r.ok) { toast(r.error, "error"); return; }
      toast(`${l.productName}: ${v} ${l.unit} — cutting`); setReweigh(null); onChanged();
    }
    catch { toast("Could not confirm", "error"); }
    finally { setBusy(null); }
  };
  const markDone = async (l: Line) => { setBusy(l.id); try { const r = await updateLineStatusAction(l.id, "ready"); if (!r.ok) toast(r.error, "error"); onChanged(); } finally { setBusy(null); } };
  const doCancel = async () => {
    if (!cancel) return; setBusy(cancel.id);
    try {
      const r = await voidLineAction(cancel.id, "Cancelled at station");
      if (!r.ok) { toast(r.error, "error"); setCancel(null); return; }
      toast(`${cancel.productName} cancelled — counter notified`); setCancel(null); onChanged();
    }
    catch { toast("Could not cancel", "error"); }
    finally { setBusy(null); }
  };
  const readScale = async (l: Line) => {
    if (!scale.supported) return toast("Scale reading needs Chrome or Edge with the scale on USB / Bluetooth-serial", "error");
    if (!scale.connected) { const ok = await scale.connect(); if (!ok) return toast("Scale not connected", "error"); toast("Scale connected — press Read again when the weight is steady"); return; }
    if (scale.weight == null) return toast("No reading from the scale yet", "error");
    onWeight(l, String(scale.weight));
  };

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4 p-5">
      <div className="flex items-end justify-between gap-4 border-b border-zinc-800 pb-3">
        <div>
          <div className="flex items-baseline gap-3"><span className="text-5xl font-black tracking-tight">#{ticket.tokenNo ?? ticket.ticketNo}</span><span className="rounded bg-zinc-800 px-2 py-0.5 text-xs font-bold uppercase tracking-wider">{ticket.orderType?.replace("_", " ") ?? "order"}</span>{ticket.kind !== "new" && <span className="rounded bg-amber-500 px-2 py-0.5 text-xs font-bold uppercase text-black">{ticket.kind}</span>}{ticket.paid && <span className="rounded bg-sky-600 px-2 py-0.5 text-xs font-bold uppercase" title="Billed at the counter already — quantities are locked">Paid</span>}</div>
          <div className="mt-1 text-sm text-zinc-400">{ticket.customerName ?? "Walk-in customer"} · ordered {fmtTime(ticket.createdAt)}{forLater(ticket.promisedAt) && <span className="ml-2 rounded bg-amber-400 px-1.5 py-0.5 text-xs font-bold uppercase text-black">For {forLater(ticket.promisedAt)}</span>}</div>
          {ticket.notes && <div className="mt-1 text-sm italic text-amber-300">“{ticket.notes}”</div>}
        </div>
        <div className="text-right"><div className="font-mono text-3xl font-bold tabular-nums">{String(Math.floor(secs / 60)).padStart(2, "0")}:{String(secs % 60).padStart(2, "0")}</div><div className="text-[11px] text-zinc-500">waiting</div></div>
      </div>

      {scale.supported && <div className="flex items-center gap-3 text-xs text-zinc-400"><span className={`h-2 w-2 rounded-full ${scale.connected ? "bg-emerald-500" : "bg-zinc-600"}`} />{scale.connected ? <>Scale connected · live {scale.weight ?? "—"} {scale.stable ? <span className="text-emerald-400">steady</span> : <span className="text-amber-400">moving</span>}</> : <button onClick={() => void scale.connect()} className="underline hover:text-zinc-200">Connect weighing scale</button>}</div>}

      <div className={`grid gap-4 ${active ? "lg:grid-cols-[1fr_230px]" : ""}`}>
      <div className="flex flex-col gap-3">
        {ticket.lines.map((l) => {
          const done = lineDone(l); const voided = l.status === "voided";
          return (
            <div key={l.id} onClick={() => !done && !lineWeighed(l) && l.qtyEditable && setActiveId(l.id)} className={`rounded-xl border p-4 ${active?.id === l.id ? "ring-2 ring-sky-400 " : ""}${voided ? "border-zinc-800 bg-zinc-900/40 opacity-60" : done ? "border-emerald-800 bg-emerald-950/30" : l.status === "preparing" ? "border-amber-700 bg-zinc-900" : "border-zinc-700 bg-zinc-900"}`}>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1">
                  <div className={`text-2xl font-bold leading-tight ${voided ? "line-through" : ""}`}>{l.productName}{l.variationName && <span className="text-base font-normal text-zinc-400"> · {l.variationName}</span>}</div>
                  <div className="mt-0.5 text-sm text-zinc-400">Ordered <b className="text-amber-300">{n(l.quantity)} {l.unit}</b>{l.kitchenNote && <span className="ml-2 rounded bg-amber-950/60 px-1.5 py-0.5 text-amber-300">Note: {l.kitchenNote}</span>}</div>
                  {done && !voided && <div className="mt-1 text-sm font-semibold text-emerald-400">✓ Ready to deliver{l.confirmedQty ? ` — ${n(l.confirmedQty)} ${l.unit}` : ""}</div>}
                  {lineWeighed(l) && !done && <div className="mt-1 text-sm font-semibold text-amber-300">⚖ Weighed {n(l.confirmedQty)} {l.unit} — in process</div>}
                  {voided && <div className="mt-1 text-sm font-semibold text-zinc-400">Cancelled</div>}
                </div>
                {!done && lineWeighed(l) && reweigh !== l.id && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button disabled={busy === l.id} onClick={() => void markDone(l)} className="h-14 rounded-lg bg-emerald-600 px-6 text-base font-bold text-white hover:bg-emerald-500 disabled:opacity-50">✓ Complete</button>
                    {l.qtyEditable && !ticket.paid && <button onClick={() => { setReweigh(l.id); setQty((q) => ({ ...q, [l.id]: String(n(l.confirmedQty)) })); }} className="h-14 rounded-lg border border-zinc-600 bg-zinc-800 px-3 text-sm font-semibold hover:bg-zinc-700">Change weight</button>}
                    {canVoid && <button disabled={busy === l.id} onClick={() => setCancel(l)} className="h-14 rounded-lg border border-red-900 bg-red-950/40 px-3 text-sm font-semibold text-red-300 hover:bg-red-900/50">✕ Cancel item</button>}
                  </div>
                )}
                {!done && (!lineWeighed(l) || reweigh === l.id) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {l.qtyEditable && !ticket.paid ? (<>
                      <div className="flex items-center rounded-lg border border-zinc-600 bg-zinc-950 focus-within:border-sky-400">
                        <input type="text" inputMode="decimal" pattern="[0-9.]*" value={qty[l.id] ?? ""} placeholder={String(n(l.quantity))} onChange={(e) => onWeight(l, e.target.value.replace(/[^0-9.]/g, ""))} onFocus={(e) => e.target.select()} className="h-14 w-36 bg-transparent px-3 text-right font-mono text-3xl font-bold text-white outline-none" />
                        <span className="pr-3 text-sm text-zinc-400">{l.unit}</span>
                      </div>
                      {scale.supported && <button onClick={() => void readScale(l)} className="h-14 rounded-lg border border-zinc-600 bg-zinc-800 px-3 text-sm font-semibold hover:bg-zinc-700" title="Take the weight from the scale">⚖ Read scale</button>}
                      <button disabled={busy === l.id} onClick={() => void confirm(l)} className="h-14 rounded-lg bg-emerald-600 px-5 text-base font-bold text-white hover:bg-emerald-500 disabled:opacity-50">✓ Confirm weight → cut</button>
                    </>) : (
                      <button disabled={busy === l.id} onClick={() => void markDone(l)} className="h-14 rounded-lg bg-emerald-600 px-5 text-base font-bold text-white hover:bg-emerald-500 disabled:opacity-50">✓ Complete</button>
                    )}
                    {canVoid && <button disabled={busy === l.id} onClick={() => setCancel(l)} className="h-14 rounded-lg border border-red-900 bg-red-950/40 px-3 text-sm font-semibold text-red-300 hover:bg-red-900/50">✕ Cancel item</button>}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {active && (
        <div className="select-none self-start rounded-xl border border-zinc-700 bg-zinc-900 p-3 lg:sticky lg:top-4">
          <div className="mb-1 truncate text-xs text-zinc-400">Weight for <b className="text-zinc-200">{active.productName}</b></div>
          <div className="mb-2 flex h-14 items-center justify-end rounded-lg border border-zinc-700 bg-zinc-950 px-3 font-mono text-3xl font-bold tabular-nums">{qty[active.id] || <span className="text-zinc-600">{n(active.quantity)}</span>}<span className="ml-2 text-sm text-zinc-500">{active.unit}</span></div>
          <div className="grid grid-cols-3 gap-2">
            {["7", "8", "9", "4", "5", "6", "1", "2", "3", ".", "0", "⌫"].map((k) => (
              <button key={k} onClick={() => keyPress(k)} className="h-14 rounded-lg border border-zinc-700 bg-zinc-800 text-2xl font-bold hover:bg-zinc-700 active:bg-zinc-600">{k}</button>
            ))}
            <button onClick={() => keyPress("C")} className="h-12 rounded-lg border border-zinc-700 bg-zinc-800 text-sm font-semibold text-zinc-300 hover:bg-zinc-700">Clear</button>
            <button disabled={busy === active.id} onClick={() => void confirm(active)} className="col-span-2 h-12 rounded-lg bg-emerald-600 text-base font-bold text-white hover:bg-emerald-500 disabled:opacity-50">✓ Confirm {qty[active.id] || n(active.quantity)} {active.unit}</button>
          </div>
          <p className="mt-2 text-[11px] text-zinc-500">Confirm = weight fixed, cutting starts. Press <b>Complete</b> when it is packed.</p>
        </div>
      )}
      </div>

      <div className="sticky bottom-0 mt-2 flex items-center justify-between gap-3 border-t border-zinc-800 bg-zinc-950/95 py-3">
        <span className="text-sm text-zinc-400">{ticket.lines.filter(lineDone).length} of {ticket.lines.length} items ready</span>
        <button onClick={onClear} disabled={!allDone} className={`h-12 rounded-lg px-6 text-base font-black uppercase tracking-wider ${allDone ? "bg-emerald-600 text-white hover:bg-emerald-500" : "bg-zinc-800 text-zinc-500"}`} title={allDone ? "Remove this order from the screen — the counter bills it" : "Finish every item first"}>✓ Done — next order</button>
      </div>

      <ConfirmDialog open={!!cancel} title="Cancel this item?" message={cancel ? `${cancel.productName} (${n(cancel.quantity)} ${cancel.unit}) will be removed from token #${ticket.tokenNo ?? ticket.ticketNo}. The counter is told to fix the bill.` : ""} confirmLabel="Yes, cancel item" pending={busy === cancel?.id} onCancel={() => setCancel(null)} onConfirm={() => void doCancel()} />
    </div>
  );
}
