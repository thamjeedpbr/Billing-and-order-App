"use client";
import { useSyncExternalStore } from "react";
import type { RingSound } from "@/lib/order-alerts";

/**
 * The order ring on this device: its own switches (kept in this browser), and the sounds. Web Audio only, no files, so
 * it also rings on the shop's Wi-Fi with no internet. A browser stays silent until the first tap on the page:
 * `canRing()` says so, and the alert then shows a red "can't ring" strip instead of staying quiet.
 */
export type RingPrefs = { on: boolean; vibrate: boolean; /** 0–1 */ volume: number; /** one chime when an order becomes ready */ ready: boolean };
const DEFAULTS: RingPrefs = { on: true, vibrate: true, volume: 0.8, ready: true };
const KEY = "order-ring", EVENT = "order-ring";
let cached: { raw: string | null; prefs: RingPrefs } = { raw: null, prefs: DEFAULTS };

export function ringPrefs(): RingPrefs {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { /* private mode */ }
  if (raw === cached.raw) return cached.prefs;
  let prefs = DEFAULTS;
  try {
    const p = { ...DEFAULTS, ...(JSON.parse(raw ?? "{}") as Partial<RingPrefs>) };
    prefs = { on: p.on !== false, vibrate: p.vibrate !== false, ready: p.ready !== false, volume: Math.min(1, Math.max(0, Number(p.volume))) || 0 };
  } catch { /* not ours: the defaults */ }
  cached = { raw, prefs };
  return prefs;
}
export function setRingPrefs(p: Partial<RingPrefs>) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...ringPrefs(), ...p })); } catch { /* private mode: this visit only */ }
  window.dispatchEvent(new Event(EVENT));
}
const subscribe = (cb: () => void) => { window.addEventListener(EVENT, cb); window.addEventListener("storage", cb); return () => { window.removeEventListener(EVENT, cb); window.removeEventListener("storage", cb); }; };
export const useRingPrefs = () => useSyncExternalStore(subscribe, ringPrefs, () => DEFAULTS);

let ctx: AudioContext | null = null;
let out: GainNode | null = null;
function audio(): AudioContext | null {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    return (ctx ??= new Ctor());
  } catch { return null; }
}
/** Ask the browser to let this page make sound (works from a tap); true when it does. */
export async function unlockRing(): Promise<boolean> {
  const c = audio();
  if (!c) return false;
  // resume() stays pending until the page is tapped: don't wait for it
  if (c.state !== "running") await Promise.race([c.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
  return canRing();
}
export const canRing = () => ctx?.state === "running";

/** One round of a sound, in seconds; the alert starts the next round `RING_EVERY_MS` later. */
export const RING_EVERY_MS = 3_200;
export function playRing(sound: RingSound | "ready", volume: number) {
  const c = audio();
  if (!c || c.state !== "running" || volume <= 0) return;
  stopRing();
  const g = c.createGain(); g.gain.value = volume; g.connect(c.destination); out = g;
  const t = c.currentTime + 0.03;
  const note = (f: number, at: number, dur: number, v: number, type: OscillatorType = "sine") => {
    const o = c.createOscillator(), e = c.createGain();
    o.type = type; o.frequency.value = f;
    e.gain.setValueAtTime(v, t + at); e.gain.exponentialRampToValueAtTime(0.001, t + at + dur);
    o.connect(e).connect(g); o.start(t + at); o.stop(t + at + dur);
  };
  if (sound === "ready") { note(784, 0, 0.3, 0.35); note(1047, 0.18, 0.5, 0.35); }
  else if (sound === "bell") [0, 0.95, 1.9].forEach((i) => { note(1047, i, 0.9, 0.55); note(1568, i + 0.18, 0.8, 0.35); });
  else if (sound === "phone") [0, 1.4].forEach((i) => { for (let j = 0; j < 10; j++) note(j % 2 ? 660 : 520, i + j * 0.08, 0.09, 0.55); });
  else for (let j = 0; j < 11; j++) note(j % 2 ? 700 : 980, j * 0.25, 0.24, 0.4, "square");
}
export function stopRing() { out?.disconnect(); out = null; try { navigator.vibrate?.(0); } catch { /* not allowed yet */ } }
export const canVibrate = () => typeof navigator !== "undefined" && typeof navigator.vibrate === "function";
export function buzz() { if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return; try { navigator.vibrate?.([500, 250, 500, 250, 500]); } catch { /* not allowed yet */ } }

/** Settings › Test: the alert shows a made-up order on this device only. */
export const TEST_EVENT = "order-ring-test";
export const testAlert = () => window.dispatchEvent(new Event(TEST_EVENT));
