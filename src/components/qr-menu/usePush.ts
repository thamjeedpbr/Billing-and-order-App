"use client";
import { useCallback, useEffect, useState } from "react";
import { canPush, isInstalled, isIos, subscribeHere } from "@/lib/browser-push";
import { readPhone, writePhone } from "./useCart";

/** hidden = nothing to offer (switched off by the shop, refused, or not possible) · ios = only from the Home Screen */
export type PushState = "hidden" | "ask" | "busy" | "failed" | "ios" | "on";

/**
 * docs/41 §6 — messages about this phone's orders. The browser's own question comes only from `ask()`, a tap on Notify
 * me: once refused there it can't be asked again. `vapid`: the platform's public key, null = the shop doesn't offer it.
 */
export function usePush(vapid: string | null, token: string, store: string, device: () => string) {
  const [state, setState] = useState<PushState>("hidden");
  useEffect(() => {
    if (!vapid) return;
    const now = (): PushState => (canPush() ? (Notification.permission === "denied" ? "hidden" : Notification.permission === "granted" && readPhone<boolean>(store) === true ? "on" : "ask") : isIos() && !isInstalled() ? "ios" : "hidden");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- what this browser can do is known only here
    setState(now());
  }, [vapid, store]);

  const tell = useCallback(async (on: boolean) => {
    const sub = on ? await subscribeHere(await navigator.serviceWorker.ready, vapid!) : null;
    const r = await fetch(`/m/${token}/push`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device: device(), sub }), signal: AbortSignal.timeout(15_000) });
    if (!((await r.json()) as { ok: boolean }).ok) throw new Error("not kept");
  }, [vapid, token, device]);

  const ask = useCallback(async () => {
    setState("busy");
    try {
      if ((await Notification.requestPermission()) !== "granted") return setState(Notification.permission === "denied" ? "hidden" : "ask");
      await tell(true); writePhone(store, true); setState("on");
    } catch { setState("failed"); }
  }, [tell, store]);
  const stop = useCallback(async () => {
    setState("busy");
    try { await tell(false); writePhone(store, false); setState("ask"); } catch { setState("on"); }
  }, [tell, store]);
  /** With a new order: the browser may have changed its address since. */
  const renew = useCallback(() => { if (state === "on") void tell(true).catch(() => undefined); }, [state, tell]);
  return { state, ask, stop, renew };
}
