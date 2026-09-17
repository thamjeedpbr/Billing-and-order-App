"use client";
import { useEffect, useState, useRef, useCallback } from "react";
import { getQueueTokensAction } from "@/lib/services/sales-orders";
import { useCoalesced, useLiveUpdates } from "@/lib/live-client";

type QueueData = NonNullable<Awaited<ReturnType<typeof getQueueTokensAction>>>;

export function TokenQueueScreen({
  locationId,
  queueKey,
  initialData,
}: {
  locationId: number;
  /** signed key from the display link */
  queueKey: string;
  initialData: QueueData;
}) {
  const [data, setData] = useState<QueueData>(initialData);
  const [currentTime, setCurrentTime] = useState<string>("");
  const knownReady = useRef<Set<string>>(new Set(initialData.ready.map((r) => r.tokenNo)));

  // Clock
  useEffect(() => {
    const updateTime = () => {
      setCurrentTime(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  // Announce newly ready tokens via Web Speech API
  const speakToken = useCallback((tokenNo: string) => {
    try {
      if ("speechSynthesis" in window) {
        const utterance = new SpeechSynthesisUtterance(`Token number ${tokenNo} is ready for pickup`);
        utterance.rate = 0.9;
        window.speechSynthesis.speak(utterance);
      }
    } catch {
      // SpeechSynthesis may require user gesture on some browsers
    }
  }, []);

  // Refetch only when an order at this location changes (live ping), not on a timer.
  const refresh = useCoalesced(async () => {
    const res = await getQueueTokensAction(locationId, queueKey).catch(() => null);
    if (!res) return;
    for (const r of res.ready) {
      if (!knownReady.current.has(r.tokenNo)) {
        knownReady.current.add(r.tokenNo);
        speakToken(r.tokenNo);
      }
    }
    // Token numbers restart every day: forget the ones that left the board, or tomorrow's 012 is never announced.
    const live = new Set(res.ready.map((r) => r.tokenNo));
    for (const t of knownReady.current) if (!live.has(t)) knownReady.current.delete(t);
    setData(res);
  });
  useLiveUpdates(initialData.topic, () => void refresh());

  return (
    <div className="flex h-screen flex-col bg-zinc-950 font-sans text-white">
      {/* Header */}
      <header className="flex h-16 shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-900 px-8">
        <div className="flex items-center gap-3">
          <span className="text-2xl font-black tracking-wider text-amber-400 uppercase">
            Order Status
          </span>
          <span className="text-base text-zinc-400 font-medium">· {data.locationName}</span>
        </div>
        <div className="font-mono text-2xl font-bold text-zinc-300">
          {currentTime}
        </div>
      </header>

      {/* Main split screen */}
      <main className="grid flex-1 grid-cols-2 divide-x divide-zinc-800">
        {/* Left: Preparing Column */}
        <div className="flex flex-col p-8 bg-zinc-950">
          <div className="mb-6 flex items-center gap-3 border-b border-zinc-800 pb-4">
            <span className="h-4 w-4 rounded-full bg-amber-500 animate-pulse" />
            <h2 className="text-3xl font-black tracking-wider uppercase text-amber-400">
              Preparing ({data.preparing.length})
            </h2>
          </div>

          <div className="grid grid-cols-3 gap-4 overflow-y-auto">
            {data.preparing.map((p) => (
              <div
                key={p.id}
                className="flex h-24 items-center justify-center rounded-2xl border border-zinc-800 bg-zinc-900/80 font-mono text-4xl font-bold text-zinc-300 shadow-lg"
              >
                #{p.tokenNo}
              </div>
            ))}
            {data.preparing.length === 0 && (
              <div className="col-span-3 py-16 text-center text-zinc-600 text-lg">
                No orders currently preparing
              </div>
            )}
          </div>
        </div>

        {/* Right: Ready Column */}
        <div className="flex flex-col p-8 bg-emerald-950/20">
          <div className="mb-6 flex items-center gap-3 border-b border-emerald-800/40 pb-4">
            <span className="h-4 w-4 rounded-full bg-emerald-500 animate-pulse" />
            <h2 className="text-3xl font-black tracking-wider uppercase text-emerald-400">
              Ready for Pickup ({data.ready.length})
            </h2>
          </div>

          <div className="grid grid-cols-3 gap-4 overflow-y-auto">
            {data.ready.map((r) => (
              <div
                key={r.id}
                className="flex h-24 items-center justify-center rounded-2xl border-2 border-emerald-500/60 bg-emerald-950/60 font-mono text-5xl font-black text-emerald-300 shadow-[0_0_24px_rgba(16,185,129,0.25)] animate-fade-in"
              >
                #{r.tokenNo}
              </div>
            ))}
            {data.ready.length === 0 && (
              <div className="col-span-3 py-16 text-center text-zinc-600 text-lg">
                No ready orders
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Footer ticker */}
      <footer className="flex h-12 shrink-0 items-center justify-between border-t border-zinc-800 bg-zinc-900 px-8 text-sm text-zinc-400">
        <span>Please collect your order at the counter when your token number appears under <b>Ready for Pickup</b>.</span>
        <span className="font-mono text-xs">Auto-updated live</span>
      </footer>
    </div>
  );
}
