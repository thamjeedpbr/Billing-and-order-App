import type { Subscription } from "@/lib/qr-menu/push";

/** Web Push in this browser (docs/41 §8): used by the guest page and by staff's "This device". Browser only. */
export const canPush = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
export const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isInstalled = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

/** This browser's address for messages, made with our key; an address made with another key is replaced. Needs permission first. */
export async function subscribeHere(reg: ServiceWorkerRegistration, key: string): Promise<Subscription> {
  const b64 = key.replace(/-/g, "+").replace(/_/g, "/"), applicationServerKey = Uint8Array.from(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
  const make = () => reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
  const sub = await make().catch(async (e) => { const old = await reg.pushManager.getSubscription(); if (!old) throw e; await old.unsubscribe(); return make(); });
  const j = sub.toJSON();
  return { endpoint: sub.endpoint, p256dh: j.keys!.p256dh!, auth: j.keys!.auth! };
}
