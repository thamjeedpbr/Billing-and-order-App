"use client";
import { useEffect, useRef, useState } from "react";
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import type { LiveChannel } from "@/lib/live";

// One realtime connection per tab (browser-only object; no auth session needed for broadcast pings).
// supabase-js (~250 KB) is loaded only when a screen first joins a channel: the app shell mounts a live hook on every
// page, and most pages never open one.
let client: { url: string; sb: Promise<SupabaseClient> } | null = null;
function rt(url: string, key: string): Promise<SupabaseClient> {
  if (client?.url !== url) {
    const c = { url, sb: import("@supabase/supabase-js").then(({ createClient }) => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })) };
    c.sb.catch(() => { if (client === c) client = null; }); // a failed chunk load: the next join tries again
    client = c;
  }
  return client.sb;
}

type LiveEvent = "changed" | "resync" | "down" | "up";
type Entry = { channel: RealtimeChannel | null; listeners: Set<(e: LiveEvent) => void>; up: boolean; everUp: boolean; closing?: ReturnType<typeof setTimeout> };

/**
 * One subscription per topic, shared by every component on the page and kept across React remounts
 * (supabase-js returns the same channel object for a topic, so tearing it down and re-joining at once breaks it).
 */
const topics = new Map<string, Entry>();

/** Desktop app (url "sse:"): the local server's event stream instead of Supabase; EventSource reconnects by itself. */
type SseEntry = { source: EventSource; listeners: Set<(e: LiveEvent) => void>; up: boolean; everUp: boolean; closing?: ReturnType<typeof setTimeout> };
const streams = new Map<string, SseEntry>();
function joinSse(topic: string, listener: (e: LiveEvent) => void): () => void {
  let entry = streams.get(topic);
  if (entry) { clearTimeout(entry.closing); entry.closing = undefined; }
  else {
    const created: SseEntry = { source: new EventSource(`/api/live/${encodeURIComponent(topic)}`), listeners: new Set(), up: false, everUp: false };
    const emit = (e: LiveEvent) => created.listeners.forEach((l) => l(e));
    created.source.addEventListener("changed", () => emit("changed"));
    created.source.onopen = () => { const again = created.everUp; created.up = created.everUp = true; emit("up"); if (again) emit("resync"); };
    created.source.onerror = () => { if (created.up) { created.up = false; emit("down"); } };
    streams.set(topic, created);
    entry = created;
  }
  const e = entry;
  e.listeners.add(listener);
  if (e.up) listener("up");
  return () => {
    e.listeners.delete(listener);
    if (e.listeners.size) return;
    e.closing = setTimeout(() => { if (e.listeners.size || streams.get(topic) !== e) return; streams.delete(topic); e.source.close(); }, 2000);
  };
}

function join(url: string, key: string, topic: string, listener: (e: LiveEvent) => void): () => void {
  if (url === "sse:") return joinSse(topic, listener);
  let entry = topics.get(topic);
  if (entry) {
    clearTimeout(entry.closing);
    entry.closing = undefined;
  } else {
    const created: Entry = { channel: null, listeners: new Set(), up: false, everUp: false };
    const emit = (e: LiveEvent) => created.listeners.forEach((l) => l(e));
    void rt(url, key).then((sb) => {
      if (topics.get(topic) !== created) return; // torn down while supabase-js was loading
      created.channel = sb.channel(topic)
        .on("broadcast", { event: "changed" }, () => emit("changed"))
        .subscribe((status, err) => {
          if (topics.get(topic) !== created) return; // torn down
          if (process.env.NODE_ENV !== "production") console.info(`[live] ${topic.split("-").slice(0, 2).join("-")}: ${status}`, err ?? "");
          if (status === "SUBSCRIBED") {
            const reconnect = created.everUp;
            created.up = created.everUp = true;
            emit("up");
            if (reconnect) emit("resync"); // data may have changed while we were offline
          } else if (created.up || !created.everUp) {
            created.up = false;
            emit("down");
          }
        });
    }, () => { if (topics.get(topic) === created && !created.everUp) emit("down"); }); // couldn't load: the safety poll goes fast
    topics.set(topic, created);
    entry = created;
  }
  const e = entry;
  e.listeners.add(listener);
  if (e.up) listener("up"); // a screen joining a shared, already-connected channel learns its state
  return () => {
    e.listeners.delete(listener);
    if (e.listeners.size) return;
    // Let a remount (React dev) or the next screen reuse it before closing the channel.
    e.closing = setTimeout(() => {
      if (e.listeners.size || topics.get(topic) !== e) return;
      topics.delete(topic);
      const ch = e.channel;
      if (ch) void rt(url, key).then((sb) => sb.removeChannel(ch));
    }, 2000);
  };
}

/**
 * Refetch when the server says orders changed (see lib/live.ts). supabase-js reconnects by itself; after a reconnect
 * (and when a hidden tab comes back) the screen re-syncs once. The ping is best-effort (a 3 s timeout on the server,
 * websockets blocked on some networks), so a slow safety poll backs it up — faster while the channel is down — and a
 * kitchen never sits on a missed order. Pings are coalesced (not re-armed), so a flood on the public topic can't
 * starve or storm the refetch.
 */
const POLL_UP_MS = 30_000, POLL_DOWN_MS = 8_000;
export function useLiveUpdates(channel: LiveChannel | null | undefined, onChange: () => void) {
  const cb = useRef(onChange);
  useEffect(() => { cb.current = onChange; });
  const topic = channel?.topic ?? null, url = channel?.url ?? "", key = channel?.key ?? "";

  useEffect(() => {
    if (!topic || !url || !key) return;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let poll: ReturnType<typeof setTimeout> | undefined;
    let wasHidden = false, up = false;
    const schedulePoll = () => { clearTimeout(poll); poll = setTimeout(() => { if (document.visibilityState !== "hidden") cb.current(); schedulePoll(); }, up ? POLL_UP_MS : POLL_DOWN_MS); };
    const fire = () => { if (debounce) return; debounce = setTimeout(() => { debounce = undefined; cb.current(); schedulePoll(); }, 250); };

    const leave = join(url, key, topic, (e) => {
      if (e === "up" || e === "down") { up = e === "up"; schedulePoll(); }
      if (e === "changed" || e === "resync") fire();
    });
    schedulePoll();
    // A hidden tab may have been throttled or disconnected: catch up once when it comes back.
    const onVisibility = () => {
      if (document.visibilityState === "hidden") wasHidden = true;
      else if (wasHidden) { wasHidden = false; fire(); }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(debounce); clearTimeout(poll);
      document.removeEventListener("visibilitychange", onVisibility);
      leave();
    };
  }, [topic, url, key]);
}

/**
 * Overlapping refetches collapse: while one runs, further calls queue a single re-run
 * (a screen's own action refresh and the live ping for the same change arrive together).
 */
class Coalescer {
  private fn: () => Promise<unknown> = async () => {};
  private running: Promise<void> | null = null;
  private again = false;
  setTarget(fn: () => Promise<unknown>) { this.fn = fn; }
  run = (): Promise<void> => {
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      try { do { this.again = false; await this.fn(); } while (this.again); }
      finally { this.running = null; }
    })();
    return this.running;
  };
}

/** Stable, coalesced version of a refetch callback (always calls the latest `fn`). */
export function useCoalesced(fn: () => Promise<unknown>): () => Promise<void> {
  const [c] = useState(() => new Coalescer());
  useEffect(() => { c.setTarget(fn); });
  return c.run;
}
