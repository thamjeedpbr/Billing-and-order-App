"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Toggle } from "@/components/store/StoreUI";
import { toast } from "@/components/ui/toast";
import { canPush, isIos, subscribeHere } from "@/lib/browser-push";
import { desktop, isAndroidApp, type AndroidPushConfig } from "@/lib/desktop";
import { appPushOnAction, staffPushHereAction, staffPushOffAction, staffPushOnAction } from "@/app/(app)/settings/order-alerts/device/actions";
import { Row } from "./SettingRows";

const SCOPE = "/push/";
const worker = async () => {
  const reg = await navigator.serviceWorker.register("/push/sw.js", { scope: SCOPE });
  if (reg.active) return reg;
  const sw = reg.installing ?? reg.waiting;
  await new Promise<void>((done) => { if (!sw) return done(); sw.addEventListener("statechange", () => { if (sw.state === "activated") done(); }); });
  return reg;
};

const never = () => () => {};
const TITLE = "New orders with the app closed";

/** docs/41 §7 — a message for a new order while the app is closed: Web Push in a browser, Firebase in the Android app. */
export function StaffPush({ vapid, app }: { vapid: string; app: AndroidPushConfig | null }) {
  const android = useSyncExternalStore<boolean | null>(never, isAndroidApp, () => null); // known only on the device
  return android === null ? null : android ? <AppPush app={app} /> : <BrowserPush vapid={vapid} />;
}

/** `app`: our Firebase project; null = not set up yet. */
function AppPush({ app }: { app: AndroidPushConfig | null }) {
  const [state, setState] = useState<"look" | "off" | "on" | "busy" | "blocked" | "old">("look");
  useEffect(() => {
    void (async () => {
      const p = desktop()?.androidPush;
      if (!p) return setState("old");
      const now = await p.state();
      const r = now.allowed && now.address ? await staffPushHereAction({ endpoint: now.address }) : null;
      setState(r?.ok && r.data.on ? "on" : "off");
    })().catch(() => setState("off"));
  }, []);
  const change = async (on: boolean) => {
    const p = desktop()!.androidPush!, was = state; setState("busy");
    try {
      if (!on) {
        const { address, kept } = await p.state(), endpoint = address ?? kept;
        if (endpoint) { const r = await staffPushOffAction({ endpoint }); if (!r.ok) throw new Error(r.error.message); }
        await p.keep(null);
        return setState("off");
      }
      const got = await p.on(app!);
      if (!got.ok) {
        setState(got.error === "blocked" ? "blocked" : "off");
        if (got.error !== "blocked") toast(got.error === "restart" ? "Close the app fully, open it again, then switch this on" : "Google's message service didn't answer. Check the internet, and that this device has Google Play", "error");
        return;
      }
      const r = await appPushOnAction({ address: got.address });
      if (!r.ok) throw new Error(r.error.message);
      await p.keep(got.address);
      setState("on"); toast("This device gets new orders");
    } catch (e) { console.error(e); setState(was); toast("That didn't work. Check the internet and try again.", "error"); }
  };
  const can = state !== "old" && (!!app || state === "on");
  const hint = state === "old" ? "Update the Quikpair app on this device first, then come back here" : !can ? "Not available yet"
    : state === "blocked" ? "Notifications are blocked. Allow them in Android Settings › Apps › Quikpair ERP › Notifications, then switch this on again" : "This device rings for each new order from the menu or online store, also when the app is closed. Signing out ends it";
  return <Row label={TITLE} hint={hint} red={state === "blocked"}>{can && <Toggle label={TITLE} on={state === "on"} disabled={state === "busy" || state === "look"} onChange={(v) => void change(v)} />}</Row>;
}

/** `vapid`: the platform's public key. */
function BrowserPush({ vapid }: { vapid: string }) {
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
  const hint = state === "no" ? (isIos() ? "Not possible in this browser on iPhone or iPad. Use an Android phone or a computer" : "Not possible in this browser. Open the website in Chrome or Edge on this device, and switch it on there")
    : state === "blocked" ? "Notifications are blocked for this site. Allow them in the browser's site settings, then open this page again" : "A message with one short sound for each new order from the menu or online store. Signing out ends it";
  return <Row label={TITLE} hint={hint} red={state === "blocked"}>{state !== "no" && state !== "blocked" && <Toggle label={TITLE} on={state === "on"} disabled={state === "busy" || state === "look"} onChange={(v) => void change(v)} />}</Row>;
}
