"use client";
import { useEffect, useState } from "react";
import { Toggle } from "@/components/store/StoreUI";
import { toast } from "@/components/ui/toast";
import { canPush, isIos, subscribeHere } from "@/lib/browser-push";
import { staffPushHereAction, staffPushOffAction, staffPushOnAction } from "@/app/(app)/settings/order-alerts/device/actions";
import { Row } from "./SettingRows";

const SCOPE = "/push/";
const worker = async () => {
  const reg = await navigator.serviceWorker.register("/push/sw.js", { scope: SCOPE });
  if (reg.active) return reg;
  const sw = reg.installing ?? reg.waiting;
  await new Promise<void>((done) => { if (!sw) return done(); sw.addEventListener("statechange", () => { if (sw.state === "activated") done(); }); });
  return reg;
};

/** docs/41 §7 — a message for a new order while the app is closed. `vapid`: the platform's public key. */
export function StaffPush({ vapid }: { vapid: string }) {
  const [state, setState] = useState<"look" | "off" | "on" | "busy" | "blocked" | "no">("look");
  useEffect(() => {
    void (async () => {
      if (!canPush()) return setState("no");
      if (Notification.permission === "denied") return setState("blocked");
      const sub = await (await navigator.serviceWorker.getRegistration(SCOPE))?.pushManager.getSubscription();
      const r = sub && Notification.permission === "granted" ? await staffPushHereAction({ endpoint: sub.endpoint }) : null;
      setState(r?.ok && r.data.on ? "on" : "off");
    })().catch(() => setState("off"));
  }, []);
  const change = async (on: boolean) => {
    const was = state; setState("busy");
    try {
      if (!on) {
        const sub = await (await navigator.serviceWorker.getRegistration(SCOPE))?.pushManager.getSubscription();
        if (sub) { const r = await staffPushOffAction({ endpoint: sub.endpoint }); if (!r.ok) throw new Error(r.error.message); await sub.unsubscribe(); }
        return setState("off");
      }
      if ((await Notification.requestPermission()) !== "granted") return setState(Notification.permission === "denied" ? "blocked" : "off");
      const r = await staffPushOnAction(await subscribeHere(await worker(), vapid));
      if (!r.ok) throw new Error(r.error.message);
      setState("on"); toast("This device gets new orders");
    } catch (e) { console.error(e); setState(was); toast("That didn't work. Check the internet and try again.", "error"); }
  };
  const hint = state === "no" ? (isIos() ? "Not possible in this browser on iPhone or iPad. Use an Android phone or a computer" : "Not possible in the app or this browser. Open the website in Chrome or Edge on this device, and switch it on there")
    : state === "blocked" ? "Notifications are blocked for this site. Allow them in the browser's site settings, then open this page again" : "A message with one short sound for each new order from the menu or online store. Signing out ends it";
  return <Row label="New orders with the app closed" hint={hint} red={state === "blocked"}>{state !== "no" && state !== "blocked" && <Toggle label="New orders with the app closed" on={state === "on"} disabled={state === "busy" || state === "look"} onChange={(v) => void change(v)} />}</Row>;
}
