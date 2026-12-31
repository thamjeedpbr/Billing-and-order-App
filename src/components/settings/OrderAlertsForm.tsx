"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Toggle } from "@/components/store/StoreUI";
import type { OrderAlerts, RingMode, RingSound } from "@/lib/order-alerts";
import { playRing, unlockRing, useRingPrefs } from "@/lib/order-ring";
import { saveOrderAlerts } from "@/lib/services/order-actions";
import { Radio, Row, Rows } from "./SettingRows";

const RING: Array<{ v: RingMode; label: string; hint?: string }> = [
  { v: "until", label: "Until someone reviews it", hint: "Keeps ringing until it is opened, accepted or rejected" }, { v: "minute", label: "For 1 minute" }, { v: "once", label: "Once" }];
const SOUND: Array<{ v: RingSound; label: string }> = [{ v: "bell", label: "Bell" }, { v: "phone", label: "Phone ring" }, { v: "alarm", label: "Loud alarm" }];

export function OrderAlertsForm({ initial, roles, store }: { initial: OrderAlerts; roles: Array<{ id: number; name: string }>; store: boolean }) {
  const router = useRouter(); const prefs = useRingPrefs();
  const [v, setV] = useState(initial); const [err, setErr] = useState<string | null>(null); const [busy, start] = useTransition();
  const set = (p: Partial<OrderAlerts>) => setV((x) => ({ ...x, ...p }));
  const save = () => start(async () => {
    setErr(null);
    const r = await saveOrderAlerts(v);
    if (r.ok) { toast("Order alerts saved"); router.refresh(); } else setErr(r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(" ") : r.error.message);
  });
  const picked = v.roleIds;
  return (
    <form className="max-w-[640px]" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <Rows><Row label="Alert for new orders"><Toggle label="Alert for new orders" on={v.enabled} onChange={(enabled) => set({ enabled })} /></Row></Rows>
      {v.enabled && <>
        <Rows title="Which orders ring">
          <Row label="Online orders" hint={store ? "From your online store and your tables' QR menu" : "The Online store and QR menu modules are off, so none arrive"}><Toggle label="Online orders" on={v.online} disabled={!store} onChange={(online) => set({ online })} /></Row>
          <Row label="Orders taken by staff" hint="From the POS and other phones. It never rings for the person who took it"><Toggle label="Orders taken by staff" on={v.staff} onChange={(staff) => set({ staff })} /></Row>
        </Rows>
        <Rows title="How it rings">{RING.map((x) => <Row key={x.v} as="label" label={x.label} hint={x.hint}><Radio name="ring" checked={v.ring === x.v} onChange={() => set({ ring: x.v })} /></Row>)}</Rows>
        <Rows title="Ring sound">{SOUND.map((x) => (
          <Row key={x.v} label={x.label}><Button type="button" variant="secondary" aria-label={`Play ${x.label}`} onClick={() => void unlockRing().then(() => playRing(x.v, prefs.volume))}>Play</Button><Radio name="sound" label={x.label} checked={v.sound === x.v} onChange={() => set({ sound: x.v })} /></Row>))}</Rows>
        <Rows title="Who gets the alert">
          <Row as="label" label="Everyone who can accept orders"><Radio name="who" checked={picked === null} onChange={() => set({ roleIds: null })} /></Row>
          <Row as="label" label="Only these roles"><Radio name="who" checked={picked !== null} onChange={() => set({ roleIds: picked ?? [] })} /></Row>
          {picked && roles.map((r) => (
            <Row key={r.id} as="label" label={<span className="pl-4">{r.name}</span>}><input type="checkbox" checked={picked.includes(r.id)} onChange={(e) => set({ roleIds: e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id) })} className="h-5 w-5 accent-[var(--accent)]" /></Row>))}
          {store && <Row label="Only in shop hours" hint="Your online store's opening hours. Other orders wait silently in New. QR menu orders always ring"><Toggle label="Only in shop hours" on={v.shopHours} onChange={(shopHours) => set({ shopHours })} /></Row>}
        </Rows>
        {picked && <Rows title="If nobody answers">
          <Row label="Also alert the owner" hint="Administrators who aren't in the roles above"><Toggle label="Also alert the owner" on={v.owner} onChange={(owner) => set({ owner })} /></Row>
          {v.owner && <Row as="label" label="After how many minutes"><Input type="number" min={1} max={60} value={v.ownerMinutes || ""} onChange={(e) => set({ ownerMinutes: Number(e.target.value) })} className="!w-20 text-center" /></Row>}
        </Rows>}
      </>}
      {err && <div className="mb-3"><Alert>{err}</Alert></div>}
      <Button type="submit" disabled={busy || JSON.stringify(v) === JSON.stringify(initial)} hotkey="Ctrl+S" data-hotkey="save" className="max-sm:!h-14 max-sm:w-full">{busy ? "Saving…" : "Save"}</Button>
    </form>
  );
}
