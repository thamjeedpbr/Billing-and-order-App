"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { Toggle } from "@/components/store/StoreUI";
import { useAlertsHere } from "@/components/orders/OrderAlerts";
import { canRing, canVibrate, playRing, setRingPrefs, testAlert, unlockRing, useRingPrefs } from "@/lib/order-ring";
import { Row, Rows } from "./SettingRows";
import type { AndroidPushConfig } from "@/lib/desktop";
import { StaffPush } from "./StaffPush";

/** `push`: the key for messages with the app closed; null = not offered here. `app`: the same for the Android app; null = not set up yet. */
export function OrderRingForm({ push, app }: { push: string | null; app: AndroidPushConfig | null }) {
  const p = useRingPrefs(); const alerts = useAlertsHere();
  const [sound, setSound] = useState<boolean | null>(null); const [vib, setVib] = useState(false);
  useEffect(() => { const look = () => { setSound(canRing()); setVib(canVibrate()); }; const t = setInterval(look, 700); return () => clearInterval(t); }, []);
  return (
    <div className="max-w-[640px]">
      <Rows>
        <Row label="Ring on this device"><Toggle label="Ring on this device" on={p.on} onChange={(on) => setRingPrefs({ on })} /></Row>
        {vib && <Row label="Vibrate" hint="On phones that can"><Toggle label="Vibrate" on={p.vibrate} onChange={(vibrate) => setRingPrefs({ vibrate })} /></Row>}
        <Row as="label" label="Volume"><input type="range" min={0} max={1} step={0.05} value={p.volume} onChange={(e) => setRingPrefs({ volume: Number(e.target.value) })} onPointerUp={() => void unlockRing().then(() => playRing("ready", p.volume))} className="w-40 accent-[var(--accent)]" /></Row>
      </Rows>
      <Rows title="Ready to ring?">
        <Row label="New orders" hint={alerts ? "You get the alert" : "You don't get order alerts. Settings › Order alerts says who does"} red={!alerts}>{alerts && <Ok />}</Row>
        <Row label="Sound" hint={sound === false ? "Blocked until you tap Turn on" : p.volume === 0 ? "The volume is at zero" : "Allowed"} red={sound === false || p.volume === 0}>{sound === false ? <Button type="button" variant="secondary" onClick={() => void unlockRing().then(setSound)}>Turn on</Button> : p.volume > 0 && <Ok />}</Row>
        <Row label="App open" hint="Keep the app open on the screen. It can't ring while the phone is locked or the app is closed" />
        {push && alerts && <StaffPush vapid={push} app={app} />}
      </Rows>
      <Rows title="Other sounds"><Row label="Order is ready" hint="One chime when preparing is done"><Toggle label="Order is ready" on={p.ready} onChange={(ready) => setRingPrefs({ ready })} /></Row></Rows>
      {alerts && <Button type="button" variant="secondary" onClick={testAlert} className="max-sm:!h-14 max-sm:w-full">Send a test order alert</Button>}
    </div>
  );
}
const Ok = () => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5 shrink-0 text-accent" aria-hidden><path d="m4.5 12.75 6 6 9-13.5" /></svg>;
