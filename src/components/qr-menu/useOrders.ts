"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ORDERS_KEPT_MS, type GuestOrder, type GuestStage } from "@/lib/qr-menu/order";
import { readPhone, writePhone } from "./useCart";

type Kept = Array<{ id: string; at: number }>;
const over = (s: GuestStage) => s === "done" || s === "cancelled";

let audio: AudioContext | null = null;
/** Called from a tap, so the phone lets the page make a sound later. */
export function wakeSound() {
  try { audio ??= new AudioContext(); void audio.resume(); } catch { /* no sound on this phone */ }
}
/** Two notes: up for good news, down for not accepted. */
function chime(good: boolean) {
  try { navigator.vibrate?.(good ? [160, 80, 160] : [400]); } catch { /* not on this phone */ }
  if (!audio || audio.state !== "running") return;
  for (const [i, hz] of (good ? [660, 990] : [520, 350]).entries()) {
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * 0.2;
    o.frequency.value = hz; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.5);
  }
}

/**
 * This phone's orders at the shop, newest first, kept fresh while the page is on screen: every 4 seconds while one
 * waits for the shop, then every 15, and at once when the guest comes back to the page. A change makes a sound.
 */
export function useOrders(store: string, token: string) {
  const [orders, setOrders] = useState<GuestOrder[]>([]);
  const [stale, setStale] = useState(false);
  /** server clock minus this phone's */
  const [skew, setSkew] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const stages = useRef(new Map<string, GuestStage>());

  const put = useCallback((o: GuestOrder, isNew = false) => {
    const was = stages.current.get(o.id);
    stages.current.set(o.id, o.stage);
    if (was && was !== o.stage && !(o.stage === "cancelled" && o.ended?.by === "guest") && o.stage !== "done") chime(o.stage !== "cancelled");
    setSkew(new Date(o.now).getTime() - Date.now()); setNow(Date.now());
    if (isNew) writePhone(store, [{ id: o.id, at: Date.now() }, ...(readPhone<Kept>(store) ?? []).filter((x) => x.id !== o.id)].slice(0, 10));
    setOrders((l) => [o, ...l.filter((x) => x.id !== o.id)].sort((a, b) => b.placedAt.localeCompare(a.placedAt)));
  }, [store]);
  const load = useCallback(async (ids: string[]) => {
    const r = await Promise.all(ids.map((id) => fetch(`/m/${token}/order/${id}`, { cache: "no-store" }).then(async (x) => (x.status === 404 ? "gone" : x.ok ? ((await x.json()) as { order: GuestOrder }).order : null)).catch(() => null)));
    r.forEach((o, i) => {
      if (o && o !== "gone") put(o);
      else if (o === "gone") { setOrders((l) => l.filter((x) => x.id !== ids[i])); writePhone(store, (readPhone<Kept>(store) ?? []).filter((x) => x.id !== ids[i])); }
    });
    setStale(r.some((o) => o === null));
    return r.every((o) => o && o !== "gone");
  }, [token, put, store]);
  /** Signed out: the next person on this phone doesn't see what was ordered. An order still on its way stays. */
  const forget = useCallback(() => {
    const going = (id: string) => { const st = stages.current.get(id); return !!st && !over(st); };
    setOrders((l) => l.filter((o) => going(o.id))); writePhone(store, (readPhone<Kept>(store) ?? []).filter((x) => going(x.id)));
  }, [store]);

  useEffect(() => {
    const kept = readPhone<Kept>(store), mine = (Array.isArray(kept) ? kept : []).filter((x) => typeof x?.id === "string" && Date.now() - x.at < ORDERS_KEPT_MS);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- answers arrive later, from the server
    if (mine.length) void load(mine.map((x) => x.id));
  }, [store, load]);

  const live = orders.filter((o) => !over(o.stage)), ids = live.map((o) => o.id).join(), waiting = live.some((o) => o.stage === "waiting" || o.stage === "paying");
  useEffect(() => {
    if (!ids) return;
    const go = () => { if (document.visibilityState === "visible") void load(ids.split(",")); setNow(Date.now()); };
    const t = setInterval(go, waiting ? 4_000 : 15_000);
    document.addEventListener("visibilitychange", go); window.addEventListener("online", go);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", go); window.removeEventListener("online", go); };
  }, [ids, waiting, load]);

  return { orders, live, stale, now: now + skew, put, load, forget };
}
