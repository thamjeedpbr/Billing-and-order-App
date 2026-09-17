"use client";
import { useEffect, useRef, useState } from "react";
import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import type { LiveChannel } from "@/lib/live";

// One realtime connection per tab (browser-only object; no auth session needed for broadcast pings).
let client: { url: string; sb: SupabaseClient } | null = null;
function rt(url: string, key: string) {
  if (client?.url !== url) {
    client = { url, sb: createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }) };
  }
  return client.sb;
}

type LiveEvent = "changed" | "resync" | "down" | "up";
type Entry = { channel: RealtimeChannel; listeners: Set<(e: LiveEvent) => void>; up: boolean; everUp: boolean; closing?: ReturnType<typeof setTimeout> };

/**
 * One subscription per topic, shared by every component on the page and kept across React remounts
 * (supabase-js returns the same channel object for a topic, so tearing it down and re-joining at once breaks it).
 */
const topics = new Map<string, Entry>();

function join(url: string, key: string, topic: string, listener: (e: LiveEvent) => void): () => void {
  let entry = topics.get(topic);
  if (entry) {
    clearTimeout(entry.closing);
    entry.closing = undefined;
  } else {
    const created: Entry = { channel: null as unknown as RealtimeChannel, listeners: new Set(), up: false, everUp: false };
    const emit = (e: LiveEvent) => created.listeners.forEach((l) => l(e));
    created.channel = rt(url, key).channel(topic)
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
    topics.set(topic, created);
    entry = created;
  }
  const e = entry;
  e.listeners.add(listener);
  return () => {
    e.listeners.delete(listener);
    if (e.listeners.size) return;
    // Let a remount (React dev) or the next screen reuse it before closing the channel.
    e.closing = setTimeout(() => {
      if (e.listeners.size || topics.get(topic) !== e) return;
      topics.delete(topic);
      void rt(url, key).removeChannel(e.channel);
    }, 2000);
  };
}

/**
 * Refetch only when the server says orders changed (see lib/live.ts) — no timers. supabase-js reconnects by itself;
 * after a reconnect (and when a hidden tab comes back) the screen re-syncs once so nothing sent meanwhile is missed.
 */
export function useLiveUpdates(channel: LiveChannel | null | undefined, onChange: () => void) {
  const cb = useRef(onChange);
  useEffect(() => { cb.current = onChange; });
  const topic = channel?.topic ?? null, url = channel?.url ?? "", key = channel?.key ?? "";

  useEffect(() => {
    if (!topic || !url || !key) return;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let wasHidden = false;
    const fire = () => { clearTimeout(debounce); debounce = setTimeout(() => cb.current(), 250); };

    const leave = join(url, key, topic, (e) => { if (e === "changed" || e === "resync") fire(); });
    // A hidden tab may have been throttled or disconnected: catch up once when it comes back.
    const onVisibility = () => {
      if (document.visibilityState === "hidden") wasHidden = true;
      else if (wasHidden) { wasHidden = false; fire(); }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(debounce);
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
