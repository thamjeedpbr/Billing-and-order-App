"use client";
import { useEffect, useRef } from "react";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { LiveChannel } from "@/lib/live";

// One realtime connection per tab (browser-only object; no auth session needed for broadcast pings).
let client: { url: string; sb: SupabaseClient } | null = null;
function rt(ch: LiveChannel) {
  if (client?.url !== ch.url) {
    client = { url: ch.url, sb: createClient(ch.url, ch.key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }) };
  }
  return client.sb;
}

/**
 * Refetch only when the server says orders changed (see lib/live.ts). Re-syncs when the socket reconnects and when the
 * tab becomes visible; polls every `fallbackMs` only while the socket is down.
 */
export function useLiveUpdates(channel: LiveChannel | null | undefined, onChange: () => void, fallbackMs = 15000) {
  const cb = useRef(onChange);
  useEffect(() => { cb.current = onChange; });
  const topic = channel?.topic ?? null, url = channel?.url ?? "", key = channel?.key ?? "";

  useEffect(() => {
    if (!topic || !url || !key) return;
    const sb = rt({ topic, url, key });
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let fallback: ReturnType<typeof setInterval> | undefined;
    let connected = false; // the screen's data is fresh at mount — only re-sync on a *re*connect
    const fire = () => { clearTimeout(debounce); debounce = setTimeout(() => cb.current(), 250); };
    const stopFallback = () => { clearInterval(fallback); fallback = undefined; };

    const sub = sb.channel(topic).on("broadcast", { event: "changed" }, fire).subscribe((status) => {
      if (status === "SUBSCRIBED") { stopFallback(); if (connected) fire(); connected = true; }
      else if (!fallback && (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED")) fallback = setInterval(() => cb.current(), fallbackMs);
    });
    const onVisible = () => { if (document.visibilityState === "visible") fire(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(debounce); stopFallback();
      document.removeEventListener("visibilitychange", onVisible);
      void sb.removeChannel(sub);
    };
  }, [topic, url, key, fallbackMs]);
}
