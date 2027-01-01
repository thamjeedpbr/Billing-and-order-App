"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Checkbox } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { cancelOfflineReturn, finishOfflineReturn, startOfflineReturn } from "@/lib/services/offline-return";

/** The buttons of Super admin › Go back online (docs/40 §6): let the PC send its data, stay offline after all, or open. */
export function OfflineReturnButtons({ businessId, name, deviceId, pc, returning, ready, others }: {
  businessId: number; name: string; deviceId: number | null; pc: string; returning: boolean; ready: boolean;
  /** PCs whose registration ends when the website opens */
  others: string[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState<"start" | "cancel" | "finish" | null>(null);
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!returning) return;
    const t = setInterval(() => router.refresh(), 10_000);
    return () => clearInterval(t);
  }, [returning, router]);

  const show = (k: typeof open) => { setError(null); setTold(false); setOpen(k); };
  const run = async (fn: () => Promise<{ ok: true } | { ok: false; error: { message: string } }>, said: string) => {
    setBusy(true); setError(null);
    const r = await fn();
    setBusy(false);
    if (!r.ok) { setError(r.error.message); router.refresh(); return; }
    setOpen(null); toast(said); router.refresh();
  };
  const foot = (label: string, disabled: boolean, go: () => void) => <>
    {error && <Alert>{error}</Alert>}
    <div className="flex justify-end gap-2">
      <Button type="button" variant="secondary" onClick={() => setOpen(null)}>Back</Button>
      <Button type="button" disabled={busy || disabled} onClick={go}>{busy ? "Working…" : label}</Button>
    </div>
  </>;
  return <>
    {returning ? <>
      <Button type="button" variant="secondary" onClick={() => show("cancel")}>Stay offline</Button>
      <Button type="button" disabled={!ready} onClick={() => show("finish")}>Open the website…</Button>
    </> : <Button type="button" disabled={!ready || !deviceId} onClick={() => show("start")}>Go back online…</Button>}

    {open === "start" && (
      <Modal title={`Bring ${name} back online?`} onClose={() => setOpen(null)}>
        <div className="flex flex-col gap-3 text-[13.5px]">
          <p>{pc} sends everything it made while offline. The shop keeps billing on it. The website stays closed until it holds everything, and you can still cancel.</p>
          <Checkbox label={`${pc} is the PC with the shop's latest data`} checked={told} onChange={(e) => setTold(e.target.checked)} />
          {foot("Start", !told, () => void run(() => startOfflineReturn({ businessId, deviceId: deviceId! }), "The PC can send its data now"))}
        </div>
      </Modal>
    )}
    {open === "cancel" && (
      <Modal title="Stay offline?" onClose={() => setOpen(null)}>
        <div className="flex flex-col gap-3 text-[13.5px]">
          <p>{name} goes on working on its shop PC alone, and the website stays closed. Nothing on the PC changes. What it sent already is kept, so the next try has less to send.</p>
          {foot("Stay offline", false, () => void run(() => cancelOfflineReturn({ businessId }), "The business stays offline"))}
        </div>
      </Modal>
    )}
    {open === "finish" && (
      <Modal title={`Open the website for ${name}?`} onClose={() => setOpen(null)}>
        <div className="flex flex-col gap-3 text-[13.5px]">
          <p>Staff can sign in on the website again. {pc} keeps working as the shop PC and syncs with it, also when the internet is off for a while.</p>
          {others.length > 0 && <p>These PCs are removed and become read-only: {others.join(", ")}.</p>}
          {foot("Open the website", false, () => void run(() => finishOfflineReturn({ businessId }), "The website is open again"))}
        </div>
      </Modal>
    )}
  </>;
}
