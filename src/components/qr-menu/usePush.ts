"use client";
import { useCallback, useEffect, useState } from "react";
import { canPush, isInstalled, isIos, subscribeHere } from "@/lib/browser-push";
import type { Subscription } from "@/lib/qr-menu/push";
import { readPhone, writePhone } from "./useCart";

/** hidden = nothing to offer (switched off by the shop, refused, or not possible) · ios = only from the Home Screen */
export type PushState = "hidden" | "ask" | "busy" | "failed" | "ios" | "on";

/**
 * docs/41 §6 — messages about this phone's orders. The browser's own question comes only from `ask()`, a tap on Notify
 * me: once refused there it can't be asked again. `vapid`: the platform's public key, null = the shop doesn't offer it.
 */
export function usePush(vapid: string | null, token: string, store: string, device: () => string) {
  const [state, setState] = useState<PushState>("hidden");
  /** this phone gets offers; "stopped" = just now switched off here */
  const [offers, setOffers] = useState<boolean | "stopped">(false);
  useEffect(() => {
    if (!vapid) return;
    const now = (): PushState => (canPush() ? (Notification.permission === "denied" ? "hidden" : Notification.permission === "granted" && readPhone<boolean>(store) === true ? "on" : "ask") : isIos() && !isInstalled() ? "ios" : "hidden");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- what this browser can do is known only here
    setState(now());
  }, [vapid, store]);

  const say = useCallback(async (what: { sub?: Subscription | null; offers?: boolean }) => {
    const r = await fetch(`/m/${token}/push`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device: device(), ...what }), signal: AbortSignal.timeout(15_000) }), a = (await r.json()) as { ok: boolean; offers?: boolean };
    if (!a.ok) throw new Error("not kept");
    return a.offers === true;
  }, [token, device]);
  const here = useCallback(async () => subscribeHere(await navigator.serviceWorker.ready, vapid!), [vapid]);
  // offers can also be stopped from the message itself, so the shop's answer counts, not this phone's memory
  const on = state === "on";
  useEffect(() => { if (on) say({}).then((yes) => setOffers((was) => (was === "stopped" ? was : yes))).catch(() => undefined); }, [on, say]);

  const ask = useCallback(async (withOffers: boolean) => {
    setState("busy");
    try {
      if ((await Notification.requestPermission()) !== "granted") return setState(Notification.permission === "denied" ? "hidden" : "ask");
      setOffers(await say({ sub: await here(), ...(withOffers ? { offers: true } : {}) })); writePhone(store, true); setState("on");
    } catch { setState("failed"); }
  }, [say, here, store]);
  const stop = useCallback(async () => {
    setState("busy");
    try { await say({ sub: null }); writePhone(store, false); setOffers(false); setState("ask"); } catch { setState("on"); }
  }, [say, store]);
  /** Their yes or no to offers, with messages already on. */
  const setOffer = useCallback(async (yes: boolean) => { try { const now = await say({ offers: yes }); setOffers(yes ? now : "stopped"); } catch { /* no internet: the button stays as it was */ } }, [say]);
  /** With a new order: the browser may have changed its address since. */
  const renew = useCallback(() => { if (on) void here().then((sub) => say({ sub })).catch(() => undefined); }, [on, here, say]);
  return { state, offers, ask, stop, setOffer, renew };
}
export type Push = Omit<ReturnType<typeof usePush>, "renew">;
