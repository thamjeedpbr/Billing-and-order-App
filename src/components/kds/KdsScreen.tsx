"use client";
import { useEffect, useRef, useState, useCallback } from "react";
import {
  getKdsDataAction,
  updateLineStatusAction,
  bumpTicketAction,
  confirmLineQtyAction,
  recallLastBumpedAction,
  verifyStationPinAction,
} from "@/lib/services/kitchen-actions";
import { Badge, Button, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";

type Ticket = Awaited<ReturnType<typeof getKdsDataAction>>["data"] extends (infer T)[] ? T : never;

export function KdsScreen({
  station,
}: {
  station: {
    id: number;
    name: string;
    code: string | null;
    color: string | null;
    requiresPin: boolean;
    escalationMinutes: number[];
  };
}) {
  const [unlocked, setUnlocked] = useState(!station.requiresPin);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState("");
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [lastSync, setLastSync] = useState<Date>(new Date());
  const [editingQty, setEditingQty] = useState<{ [lineId: number]: string }>({});

  const knownTicketIds = useRef<Set<number>>(new Set());

  // Check session storage for PIN unlock
  useEffect(() => {
    if (station.requiresPin && typeof window !== "undefined") {
      const saved = sessionStorage.getItem(`kds_unlocked_${station.id}`);
      if (saved === "true") setUnlocked(true);
    }
  }, [station]);

  const playChime = useCallback(() => {
    if (!soundEnabled) return;
    try {
      const ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
      osc.frequency.setValueAtTime(880, ctx.currentTime + 0.1); // A5
      gain.gain.setValueAtTime(0.3, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
    } catch {
      // AudioContext not permitted before interaction
    }
  }, [soundEnabled]);

  const poll = useCallback(async () => {
    const res = await getKdsDataAction(station.id);
    if (res.ok && res.data) {
      // Check for new tickets to play chime
      let hasNew = false;
      for (const t of res.data) {
        if (!knownTicketIds.current.has(t.id)) {
          hasNew = true;
          knownTicketIds.current.add(t.id);
        }
      }
      if (hasNew && knownTicketIds.current.size > res.data.length) {
        playChime();
      }
      setTickets(res.data);
      setLastSync(new Date());
    }
    setLoading(false);
  }, [station.id, playChime]);

  // Initial load & 3-second polling interval
  useEffect(() => {
    if (!unlocked) return;
    void poll();
    const timer = setInterval(() => {
      void poll();
    }, 3000);
    return () => clearInterval(timer);
  }, [unlocked, poll]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError("");
    const res = await verifyStationPinAction(station.id, pin);
    if (res.ok) {
      setUnlocked(true);
      sessionStorage.setItem(`kds_unlocked_${station.id}`, "true");
    } else {
      setPinError(res.error || "Incorrect PIN");
    }
  };

  const handleBump = async (ticketId: number) => {
    await bumpTicketAction(ticketId);
    setTickets((ts) => ts.filter((t) => t.id !== ticketId));
    toast("Ticket bumped");
  };

  const handleRecall = async () => {
    const res = await recallLastBumpedAction(station.id);
    if (res.ok) {
      toast("Recalled last bumped ticket");
      void poll();
    } else {
      toast(res.error || "Could not recall", "error");
    }
  };

  const handleLineStatus = async (lineId: number, status: "preparing" | "ready" | "served") => {
    await updateLineStatusAction(lineId, status);
    void poll();
  };

  const handleConfirmQty = async (ticketLineId: number, actualQty: string) => {
    if (!actualQty || Number(actualQty) <= 0) {
      toast("Enter a positive quantity", "error");
      return;
    }
    await confirmLineQtyAction({ ticketLineId, actualQty });
    toast("Quantity confirmed · Line ready");
    void poll();
  };

  if (!unlocked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950 p-4 font-sans text-white">
        <form onSubmit={handleUnlock} className="w-full max-w-sm rounded-xl border border-zinc-800 bg-zinc-900 p-6 shadow-2xl text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-red-950 text-red-400">
            🔒
          </div>
          <h1 className="text-xl font-bold">{station.name}</h1>
          <p className="mt-1 text-sm text-zinc-400">Enter station display PIN</p>
          <div className="mt-4">
            <Input
              type="password"
              inputMode="numeric"
              autoFocus
              maxLength={8}
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="PIN"
              className="text-center font-mono text-2xl tracking-widest !h-12 bg-zinc-950 border-zinc-700 text-white"
            />
          </div>
          {pinError && <p className="mt-2 text-xs text-red-400">{pinError}</p>}
          <Button type="submit" variant="primary" className="mt-4 w-full !h-11 font-bold">
            Unlock KDS
          </Button>
        </form>
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col bg-zinc-950 text-zinc-100 font-sans select-none overflow-hidden">
      {/* Top KDS control bar */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-900 px-4">
        <div className="flex items-center gap-3">
          <div
            className="flex h-8 items-center rounded-md px-3 font-bold uppercase tracking-wider text-xs shadow"
            style={{ backgroundColor: station.color || "#e11d48", color: "#fff" }}
          >
            {station.code || station.name}
          </div>
          <span className="text-lg font-bold">{station.name}</span>
          <span className="flex items-center gap-1.5 text-xs text-zinc-400">
            <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
            Live
          </span>
        </div>

        <div className="flex items-center gap-3 text-sm">
          <span className="text-xs text-zinc-400 font-mono">
            {tickets.length} open {tickets.length === 1 ? "ticket" : "tickets"}
          </span>
          <button
            onClick={handleRecall}
            className="rounded border border-zinc-700 bg-zinc-800 px-3 py-1 text-xs font-semibold text-zinc-200 hover:bg-zinc-700 active:scale-95"
            title="Recall last bumped ticket"
          >
            ↩ Recall
          </button>
          <button
            onClick={() => setSoundEnabled(!soundEnabled)}
            className={`rounded border px-2.5 py-1 text-xs font-medium ${
              soundEnabled ? "border-zinc-700 bg-zinc-800 text-zinc-200" : "border-zinc-800 bg-zinc-950 text-zinc-500"
            }`}
          >
            {soundEnabled ? "🔔 Sound On" : "🔕 Sound Off"}
          </button>
        </div>
      </header>

      {/* Main tickets view */}
      <main className="flex-1 overflow-x-auto p-4">
        {loading ? (
          <div className="flex h-full items-center justify-center text-zinc-500 text-base">
            Loading kitchen tickets…
          </div>
        ) : tickets.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-zinc-600 gap-2">
            <span className="text-4xl">🍳</span>
            <p className="text-lg font-medium text-zinc-500">All clear! No pending orders.</p>
            <p className="text-xs text-zinc-600">New orders from POS will appear here automatically.</p>
          </div>
        ) : (
          <div className="flex h-full gap-4 items-start">
            {tickets.map((t) => (
              <KdsTicketCard
                key={t.id}
                ticket={t}
                escalationMinutes={station.escalationMinutes}
                editingQty={editingQty}
                setEditingQty={setEditingQty}
                onLineStatus={handleLineStatus}
                onConfirmQty={handleConfirmQty}
                onBump={() => handleBump(t.id)}
              />
            ))}
          </div>
        )}
      </main>
    </div>
  );
}

function KdsTicketCard({
  ticket,
  escalationMinutes,
  editingQty,
  setEditingQty,
  onLineStatus,
  onConfirmQty,
  onBump,
}: {
  ticket: Ticket;
  escalationMinutes: number[];
  editingQty: { [lineId: number]: string };
  setEditingQty: React.Dispatch<React.SetStateAction<{ [lineId: number]: string }>>;
  onLineStatus: (lineId: number, status: "preparing" | "ready" | "served") => void;
  onConfirmQty: (ticketLineId: number, actualQty: string) => void;
  onBump: () => void;
}) {
  const [elapsedSecs, setElapsedSecs] = useState(0);

  useEffect(() => {
    const calc = () => {
      const created = new Date(ticket.createdAt).getTime();
      const diff = Math.max(0, Math.floor((Date.now() - created) / 1000));
      setElapsedSecs(diff);
    };
    calc();
    const interval = setInterval(calc, 1000);
    return () => clearInterval(interval);
  }, [ticket.createdAt]);

  const elapsedMins = Math.floor(elapsedSecs / 60);
  const esc1 = escalationMinutes[0] ?? 10;
  const esc2 = escalationMinutes[1] ?? 20;

  let headerColor = "bg-zinc-800 border-zinc-700 text-zinc-100";
  if (ticket.kind === "void") {
    headerColor = "bg-rose-950 border-rose-800 text-rose-200";
  } else if (ticket.status === "ready") {
    headerColor = "bg-emerald-950 border-emerald-800 text-emerald-200";
  } else if (elapsedMins >= esc2) {
    headerColor = "bg-red-900 border-red-700 text-red-100 animate-pulse";
  } else if (elapsedMins >= esc1) {
    headerColor = "bg-amber-900 border-amber-700 text-amber-100";
  }

  const mm = String(elapsedMins).padStart(2, "0");
  const ss = String(elapsedSecs % 60).padStart(2, "0");

  const allReady = ticket.lines.every((l) => l.status === "ready" || l.status === "served");
  const isCooking = ticket.lines.some((l) => l.status === "preparing");

  return (
    <div className="flex w-80 shrink-0 flex-col rounded-xl border border-zinc-800 bg-zinc-900 shadow-xl overflow-hidden max-h-full">
      {/* Ticket Header */}
      <div className={`p-3 border-b ${headerColor} transition-colors`}>
        <div className="flex items-center justify-between">
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-black tracking-tight">#{ticket.tokenNo ?? ticket.ticketNo}</span>
            {ticket.orderType && (
              <span className="text-[10px] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 bg-black/40">
                {ticket.orderType.replace("_", " ")}
              </span>
            )}
          </div>
          <div className="text-right">
            <span className="font-mono text-sm font-bold">{mm}:{ss}</span>
            {ticket.kind !== "new" && (
              <div className="mt-0.5">
                <span className="text-[10px] font-bold uppercase tracking-wider rounded px-1 bg-amber-500 text-black">
                  {ticket.kind}
                </span>
              </div>
            )}
          </div>
        </div>

        {ticket.customerName && (
          <div className="mt-1 text-xs truncate opacity-80">{ticket.customerName}</div>
        )}
        {ticket.notes && (
          <div className="mt-1 text-xs italic opacity-90 border-t border-white/10 pt-1">
            "{ticket.notes}"
          </div>
        )}
      </div>

      {/* Ticket Items */}
      <div className="flex-1 overflow-y-auto divide-y divide-zinc-800 p-2 text-sm">
        {ticket.lines.map((l) => {
          const isLineReady = l.status === "ready" || l.status === "served";
          const isLinePreparing = l.status === "preparing";

          return (
            <div
              key={l.id}
              className={`py-2.5 px-1.5 transition-colors ${
                isLineReady ? "opacity-60 line-through" : ""
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="font-semibold text-zinc-100 leading-snug">
                  <span className="text-amber-400 font-bold mr-1.5">
                    {Number(l.quantity)} {l.unit}
                  </span>
                  {l.productName}
                  {l.variationName && <span className="font-normal text-zinc-400 text-xs"> ({l.variationName})</span>}
                </div>

                {/* Line Status Toggle Button */}
                <button
                  onClick={() => onLineStatus(l.id, isLinePreparing ? "ready" : "preparing")}
                  className={`shrink-0 rounded px-2 py-0.5 text-xs font-bold uppercase tracking-wider transition ${
                    isLineReady
                      ? "bg-emerald-900 text-emerald-300"
                      : isLinePreparing
                      ? "bg-amber-600 text-white animate-pulse"
                      : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700"
                  }`}
                >
                  {isLineReady ? "Ready" : isLinePreparing ? "Cooking" : "Start"}
                </button>
              </div>

              {l.kitchenNote && (
                <div className="mt-1 text-xs text-amber-300 font-medium bg-amber-950/40 rounded px-1.5 py-0.5 inline-block">
                  Note: {l.kitchenNote}
                </div>
              )}

              {/* Weigh-and-bill Actual Qty Confirmation */}
              {l.qtyEditable && !isLineReady && (
                <div className="mt-2 flex items-center gap-1.5 rounded bg-zinc-950 p-1.5 border border-zinc-800">
                  <span className="text-[11px] text-zinc-400">Actual:</span>
                  <input
                    type="number"
                    step="any"
                    placeholder={String(Number(l.quantity))}
                    value={editingQty[l.id] ?? ""}
                    onChange={(e) => setEditingQty({ ...editingQty, [l.id]: e.target.value })}
                    className="h-7 w-20 rounded bg-zinc-900 px-2 text-right font-mono font-bold text-xs text-white border border-zinc-700 focus:border-amber-500 focus:outline-none"
                  />
                  <span className="text-xs text-zinc-400">{l.unit}</span>
                  <button
                    onClick={() => onConfirmQty(l.id, editingQty[l.id] || String(Number(l.quantity)))}
                    className="ml-auto rounded bg-emerald-600 px-2 py-1 text-xs font-bold text-white hover:bg-emerald-500 active:scale-95"
                  >
                    Confirm
                  </button>
                </div>
              )}

              {l.confirmedQty && (
                <div className="mt-1 text-[11px] text-emerald-400">
                  ✓ Confirmed: {Number(l.confirmedQty)} {l.unit}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Ticket Footer Action Buttons */}
      <div className="border-t border-zinc-800 bg-zinc-950 p-2 grid grid-cols-2 gap-2">
        <button
          onClick={() => {
            for (const l of ticket.lines) {
              if (l.status === "sent") onLineStatus(l.id, "preparing");
            }
          }}
          disabled={allReady}
          className="rounded bg-zinc-800 py-2.5 text-xs font-bold text-zinc-200 hover:bg-zinc-700 active:scale-98 disabled:opacity-40"
        >
          {isCooking ? "Cooking…" : "Start All"}
        </button>

        <button
          onClick={onBump}
          className={`rounded py-2.5 text-xs font-black uppercase tracking-wider text-white shadow transition active:scale-98 ${
            allReady ? "bg-emerald-600 hover:bg-emerald-500" : "bg-zinc-800 hover:bg-zinc-700 text-zinc-300"
          }`}
        >
          {allReady ? "✓ Bump (Done)" : "Bump"}
        </button>
      </div>
    </div>
  );
}
