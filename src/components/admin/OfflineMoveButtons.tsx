"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Checkbox, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { cancelOfflineMove, finishOfflineMove, startOfflineMove } from "@/lib/services/offline-move";

/** The buttons of Super admin › Move to offline (docs/40 §2): close the website, open it again, or finish. */
export function OfflineMoveButtons({ businessId, name, deviceId, pc, moving, ready, others }: {
  businessId: number; name: string; deviceId: number | null; pc: string; moving: boolean; ready: boolean;
  /** PCs whose registration ends at Finish */
  others: string[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState<"close" | "cancel" | "finish" | null>(null);
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  // while closed, the PC's reports come in by themselves
  useEffect(() => {
    if (!moving) return;
    const t = setInterval(() => router.refresh(), 10_000);
    return () => clearInterval(t);
  }, [moving, router]);

  const show = (k: typeof open) => { setError(null); setTold(false); setTyped(""); setOpen(k); };
  const run = async (fn: () => Promise<{ ok: true } | { ok: false; error: { message: string; fieldErrors?: Record<string, string[]> } }>, said: string) => {
    setBusy(true); setError(null);
    const r = await fn();
    setBusy(false);
    if (!r.ok) { setError(r.error.message); router.refresh(); return; }
    setOpen(null); toast(said); router.refresh();
  };
  const foot = (label: string, disabled: boolean, go: () => void) => (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="secondary" onClick={() => setOpen(null)}>Back</Button>
      <Button type="button" disabled={busy || disabled} onClick={go}>{busy ? "Working…" : label}</Button>
    </div>
  );
  return <>
    {moving ? <>
      <Button type="button" variant="secondary" onClick={() => show("cancel")}>Cancel the move</Button>
      <Button type="button" disabled={!ready} onClick={() => show("finish")}>Finish…</Button>
    </> : <Button type="button" disabled={!ready || !deviceId} onClick={() => show("close")}>Close the website…</Button>}

    {open === "close" && (
      <Modal title={`Close the website for ${name}?`} onClose={() => setOpen(null)}>
        <div className="flex flex-col gap-3 text-[13.5px]">
          <p>Nobody can use this business on the website from now on. {pc} keeps billing and sends and receives the rest. You can still cancel, and the website opens again with nothing lost.</p>
          <Checkbox label="The customer knows about every note on this page" checked={told} onChange={(e) => setTold(e.target.checked)} />
          {error && <Alert>{error}</Alert>}
          {foot("Close the website", !told, () => void run(() => startOfflineMove({ businessId, deviceId: deviceId! }), "The website is closed for this business"))}
        </div>
      </Modal>
    )}
    {open === "cancel" && (
      <Modal title="Cancel the move?" onClose={() => setOpen(null)}>
        <div className="flex flex-col gap-3 text-[13.5px]">
          <p>The website opens again for {name}, with everything its PC sent meanwhile. The PC goes on syncing as before.</p>
          {error && <Alert>{error}</Alert>}
          {foot("Cancel the move", false, () => void run(() => cancelOfflineMove({ businessId }), "The website is open again"))}
        </div>
      </Modal>
    )}
    {open === "finish" && (
      <Modal title={`Finish: ${name} works offline`} onClose={() => setOpen(null)}>
        <div className="flex flex-col gap-3 text-[13.5px]">
          <p>{pc} will hold the only live copy of this business. The website stays closed, and syncing stops. The app on the PC asks for one restart within an hour.</p>
          <p className="text-ink-soft">The old cloud copy is kept and no longer changes. You can bring the company back online later from this page.</p>
          {others.length > 0 && <p>These PCs are removed and become read-only: {others.join(", ")}.</p>}
          <Field label={`Type the business name: ${name}`}><Input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus /></Field>
          {error && <Alert>{error}</Alert>}
          {foot("Finish the move", typed.trim() !== name.trim(), () => void run(() => finishOfflineMove({ businessId, name: typed }), "The business now works on its shop PC"))}
        </div>
      </Modal>
    )}
  </>;
}
