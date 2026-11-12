"use client";
import { useEffect, useState, useRef, useCallback } from "react";
import { getQueueTokensAction } from "@/lib/services/sales-orders";
import { useCoalesced, useLiveUpdates } from "@/lib/live-client";
import { ArrowRightIcon, BagCheckIcon, ClockIcon, HandIcon, HourglassIcon, PhoneIcon, PotIcon, TicketIcon, UserIcon } from "@/components/display/icons";
import { displayTimeZone } from "@/lib/format";

type QueueData = NonNullable<Awaited<ReturnType<typeof getQueueTokensAction>>>;
type Token = QueueData["ready"][number];

/** How long a freshly ready token fills the screen, and how long its tile keeps flashing afterwards. */
const CALLOUT_MS = 7000;
const FLASH_MS = 20000;

/**
 * Tile grid sized to the number of tokens: columns step up as the list grows, and the number's font is worked out
 * from the tile's real size (container units), so it is as big as it can be on a TV, a landscape or a portrait tablet.
 * Past the last step the oldest tokens give way to a "+N" tile (`max` tiles in all).
 */
function layout(count: number, side: "ready" | "preparing", longest: number) {
  // [up to this many tokens, columns]; the last step's count is the most tiles shown.
  const steps: Array<[number, number]> = side === "ready" ? [[2, 1], [4, 2], [9, 3], [16, 4]] : [[4, 2], [9, 3], [16, 4], [25, 5]];
  const max = side === "ready" ? 16 : 25;
  const [, cols] = steps.find(([upTo]) => count <= upTo) ?? [max, side === "ready" ? 4 : 5];
  const rows = Math.max(Math.ceil(Math.min(count, max) / cols), side === "ready" ? 1 : 2);
  const chars = Math.max(3, longest);
  return { cols, rows, max, fontSize: `min(${56 / rows}cqh, ${(120 / chars) / cols}cqw)` };
}
const gridCols = ["", "grid-cols-1", "grid-cols-2", "grid-cols-3", "grid-cols-4", "grid-cols-5"];

/** Two rising notes — the same "ding" family as the kitchen screen, so staff and customers learn one sound. */
function playChime() {
  try {
    const ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    ([[784, 0], [1047, 0.18], [1319, 0.36]] as const).forEach(([f, t]) => {
      const o = ctx.createOscillator(), g = ctx.createGain(); o.connect(g); g.connect(ctx.destination);
      o.type = "sine"; o.frequency.value = f; g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.35, ctx.currentTime + t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.5);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.55);
    });
  } catch { /* audio needs a user gesture on some browsers */ }
}

/**
 * Customer-facing token display (kitchen-orders.md §5b). Built to be read from across the shop by anyone, including
 * customers who don't read: huge numbers, amber = still cooking, green = ready, icons instead of sentences, and a
 * full-screen green call-out (with chime + spoken number) the moment a token turns ready.
 */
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
  // Tokens that turned ready while this screen was open: tokenNo → when. Drives the call-out and the tile flash.
  const [fresh, setFresh] = useState<Map<string, number>>(new Map());
  const [callouts, setCallouts] = useState<string[]>([]);

  // Clock
  useEffect(() => {
    const updateTime = () => {
      setCurrentTime(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZone: displayTimeZone() }));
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
    const turned: string[] = [];
    for (const r of res.ready) {
      if (!knownReady.current.has(r.tokenNo)) {
        knownReady.current.add(r.tokenNo);
        turned.push(r.tokenNo);
      }
    }
    // Token numbers restart every day: forget the ones that left the board, or tomorrow's 012 is never announced.
    const live = new Set(res.ready.map((r) => r.tokenNo));
    for (const t of knownReady.current) if (!live.has(t)) knownReady.current.delete(t);
    if (turned.length) {
      playChime();
      turned.forEach(speakToken);
      const now = Date.now();
      setFresh((m) => { const next = new Map(m); for (const t of turned) next.set(t, now); return next; });
    }
    // Queue call-outs for the new ones; drop any whose token was collected before its turn came.
    setCallouts((q) => [...q.filter((t) => live.has(t)), ...turned]);
    setData(res);
  });
  useLiveUpdates(initialData.topic, () => void refresh());

  // One call-out at a time, in the order the tokens turned ready.
  const callout = callouts[0] ?? null;
  const calloutToken = callout ? data.ready.find((r) => r.tokenNo === callout) ?? null : null;
  useEffect(() => {
    if (!callout) return;
    const t = setTimeout(() => setCallouts((q) => q.slice(1)), CALLOUT_MS);
    return () => clearTimeout(t);
  }, [callout]);
  // Stop flashing tiles after a while so the newest stays the one that moves.
  useEffect(() => {
    if (!fresh.size) return;
    const t = setInterval(() => setFresh((m) => {
      const next = new Map([...m].filter(([, at]) => Date.now() - at < FLASH_MS));
      return next.size === m.size ? m : next;
    }), 1000);
    return () => clearInterval(t);
  }, [fresh.size]);

  return (
    <div className="relative flex h-screen flex-col bg-zinc-950 font-sans text-white">
      {/* Header: where you are + time. Kept small: the numbers below are what matters. */}
      <header className="flex h-[8vh] min-h-12 shrink-0 items-center justify-between bg-zinc-900 px-[3vw]">
        <span className="flex items-center gap-[1vw] text-[min(3.6vh,2.4vw)] portrait:text-[min(2.6vh,4vw)] font-bold text-zinc-200">
          <TicketIcon className="h-[1.1em] w-[1.1em] text-zinc-400" />{data.locationName}
        </span>
        <span className="flex items-center gap-[1.5vw]">
          <span className="flex items-center gap-2 text-[min(2vh,1.4vw)] font-semibold uppercase tracking-widest text-zinc-500"><span className="h-[1.2vh] w-[1.2vh] animate-pulse rounded-full bg-emerald-500" />Live</span>
          <span className="font-mono text-[min(4.4vh,3vw)] portrait:text-[min(3vh,5vw)] font-bold tabular-nums text-zinc-200">{currentTime}</span>
        </span>
      </header>

      {/* Preparing (amber, smaller) | Ready (green, bigger). Portrait tablets stack with Ready on top. */}
      <main className="grid min-h-0 flex-1 grid-cols-[2fr_3fr] portrait:grid-cols-1 portrait:grid-rows-[3fr_2fr]">
        <Column side="preparing" tokens={data.preparing} fresh={fresh} />
        <Column side="ready" tokens={data.ready} fresh={fresh} />
      </main>

      {/* How it works, in pictures: your token → wait (amber) → ready (green) → collect. */}
      <footer className="flex h-[10vh] min-h-14 shrink-0 items-center justify-center gap-[2vw] bg-zinc-900 px-[3vw] text-[min(2.6vh,1.7vw)] portrait:text-[min(2vh,3vw)] font-bold uppercase tracking-wide">
        <Step icon={<TicketIcon className="h-[1.8em] w-[1.8em]" />} label="Your number" className="text-zinc-200" />
        <ArrowRightIcon className="h-[1.6em] w-[1.6em] text-zinc-600" />
        <Step icon={<HourglassIcon className="h-[1.8em] w-[1.8em]" />} label="Wait" className="text-amber-400" />
        <ArrowRightIcon className="h-[1.6em] w-[1.6em] text-zinc-600" />
        <Step icon={<BagCheckIcon className="h-[1.8em] w-[1.8em]" />} label="Ready" className="text-emerald-400" />
        <ArrowRightIcon className="h-[1.6em] w-[1.6em] text-zinc-600" />
        <Step icon={<HandIcon className="h-[1.8em] w-[1.8em]" />} label="Collect" className="text-emerald-300" />
      </footer>

      {calloutToken && <Callout key={calloutToken.tokenNo} token={calloutToken} />}
    </div>
  );
}

function Column({ side, tokens, fresh }: { side: "ready" | "preparing"; tokens: Token[]; fresh: Map<string, number> }) {
  const ready = side === "ready";
  const l = layout(tokens.length, side, Math.max(0, ...tokens.map((t) => t.tokenNo.length)));
  // Ready: newest first, so a token that just turned ready is at the top-left. Preparing: oldest first (next up).
  const ordered = ready ? [...tokens].sort((a, b) => (fresh.get(b.tokenNo) ?? 0) - (fresh.get(a.tokenNo) ?? 0) || b.id - a.id) : tokens;
  const overflow = ordered.length > l.max ? ordered.length - (l.max - 1) : 0;
  const shown = overflow ? ordered.slice(0, l.max - 1) : ordered;
  return (
    <section className={`flex min-h-0 flex-col ${ready ? "bg-emerald-950/50 portrait:row-start-1" : "bg-zinc-950"}`}>
      <div className={`flex h-[13vh] min-h-16 portrait:h-[8vh] shrink-0 items-center gap-[1.2vw] px-[2.5vw] ${ready ? "bg-emerald-500 text-emerald-950" : "bg-amber-400 text-amber-950"}`}>
        {ready
          ? <BagCheckIcon className="h-[9vh] w-[9vh] shrink-0 portrait:h-[6vh] portrait:w-[6vh]" />
          : <PotIcon className="h-[9vh] w-[9vh] shrink-0 portrait:h-[6vh] portrait:w-[6vh] animate-[steam_2.4s_ease-in-out_infinite]" />}
        <h2 className="text-[min(8vh,4.6vw)] portrait:text-[min(5vh,9vw)] font-black uppercase leading-none tracking-wide">{ready ? "Ready" : "Preparing"}</h2>
        <span className="flex-1" />
        <span className={`flex h-[8vh] min-w-[8vh] items-center justify-center rounded-full px-[1vh] text-[min(5vh,3vw)] portrait:h-[6vh] portrait:min-w-[6vh] portrait:text-[min(3.6vh,6vw)] font-black tabular-nums ${ready ? "bg-emerald-950 text-emerald-300" : "bg-amber-950 text-amber-300"}`}>{tokens.length}</span>
      </div>

      {tokens.length === 0 ? (
        <div className={`flex flex-1 items-center justify-center ${ready ? "text-emerald-900" : "text-zinc-800"}`}>
          {ready ? <BagCheckIcon className="h-[26vh] w-[26vh]" /> : <HourglassIcon className="h-[26vh] w-[26vh]" />}
        </div>
      ) : (
        <div className="min-h-0 flex-1 p-[2vh] [container-type:size]">
        <div className={`grid h-full gap-[1.4vh] ${gridCols[l.cols]}`} style={{ gridTemplateRows: `repeat(${l.rows}, minmax(0, 1fr))`, fontSize: l.fontSize }}>
          {shown.map((t) => {
            const flashing = ready && fresh.has(t.tokenNo);
            return (
              <div
                key={t.id}
                className={`flex min-h-0 items-center justify-center rounded-[2vh] font-black leading-none tabular-nums ${
                  ready
                    ? `bg-emerald-400 text-emerald-950 ${flashing ? "animate-[ready-flash_1.1s_ease-in-out_4] ring-[0.8vh] ring-white" : ""}`
                    : "border-[0.5vh] border-amber-400/70 bg-amber-400/10 text-amber-200"
                }`}
              >
                {t.customer ? (
                  <span className="flex w-full min-w-0 flex-col items-center px-[0.12em]">
                    <span className="text-[0.74em]">{t.tokenNo}</span>
                    <CustomerLine token={t} className={`mt-[0.08em] text-[0.2em] ${ready ? "text-emerald-900" : "text-amber-100/80"}`} />
                  </span>
                ) : t.tokenNo}
              </div>
            );
          })}
          {overflow > 0 && (
            <div className={`flex min-h-0 items-center justify-center rounded-[2vh] font-black ${ready ? "bg-emerald-900 text-emerald-300" : "bg-zinc-900 text-zinc-400"}`}>+{overflow}</div>
          )}
        </div>
        </div>
      )}
    </section>
  );
}

const fmtOrdered = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() });

/** A named customer's tile line: name · phone ending, then the order date and time. Walk-in tiles have none. */
function CustomerLine({ token, className }: { token: Token; className: string }) {
  if (!token.customer) return null;
  return (
    <span className={`flex w-full min-w-0 flex-col items-center gap-[0.12em] font-bold leading-tight ${className}`}>
      <span className="flex max-w-full min-w-0 items-center gap-[0.3em]">
        <UserIcon className="h-[1em] w-[1em] shrink-0" /><span className="truncate">{token.customer.name}</span>
      </span>
      <span className="flex max-w-full flex-wrap items-center justify-center gap-x-[0.6em] whitespace-nowrap text-[0.82em] font-semibold tabular-nums opacity-90">
        {token.customer.phoneEnd && <span className="flex items-center gap-[0.2em]"><PhoneIcon className="h-[0.95em] w-[0.95em]" />••{token.customer.phoneEnd}</span>}
        <span className="flex items-center gap-[0.25em]" suppressHydrationWarning><ClockIcon className="h-[1em] w-[1em] shrink-0" />{fmtOrdered(token.orderedAt)}</span>
      </span>
    </span>
  );
}

function Step({ icon, label, className }: { icon: React.ReactNode; label: string; className: string }) {
  return <span className={`flex items-center gap-[0.6vw] whitespace-nowrap ${className}`}>{icon}{label}</span>;
}

/** Full-screen call-out for a token that just turned ready: the number fills the screen, green, with "collect" pictograms. */
function Callout({ token }: { token: Token }) {
  return (
    <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-[2vh] bg-emerald-500 text-emerald-950" role="alert" aria-live="assertive">
      <div className="flex animate-[callout-in_.6s_ease-out] flex-col items-center gap-[2vh]">
        <span className="flex items-center gap-[2vw] text-[min(10vh,6vw)] font-black uppercase tracking-wider">
          <BagCheckIcon className="h-[1.2em] w-[1.2em]" />Ready
        </span>
        <span className="rounded-[4vh] bg-white px-[5vw] py-[1vh] text-[min(42vh,30vw)] font-black leading-none tabular-nums text-emerald-950 shadow-[0_2vh_6vh_rgba(0,0,0,.25)]">{token.tokenNo}</span>
        {token.customer && <CustomerLine token={token} className="text-[min(4.4vh,3vw)] text-emerald-950" />}
        <span className="flex items-center gap-[2vw] text-[min(7vh,4.5vw)] font-black uppercase tracking-wider">
          <HandIcon className="h-[1.3em] w-[1.3em]" />Collect<ArrowRightIcon className="h-[1.3em] w-[1.3em]" />
        </span>
      </div>
      <span className="absolute bottom-0 left-0 h-[1.2vh] w-full origin-left bg-emerald-950/40" style={{ animation: `callout-bar ${CALLOUT_MS}ms linear forwards` }} />
    </div>
  );
}
