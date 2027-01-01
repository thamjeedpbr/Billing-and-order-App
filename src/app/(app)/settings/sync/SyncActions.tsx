"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { retryHeld } from "./actions";

type DesktopSync = { sync?: { now: () => Promise<boolean> } };

/** "Sync now" (asks the desktop shell, which holds the PC's sync token) and "Refresh". */
export function SyncNow() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const now = async () => {
    const d = (window as unknown as { desktop?: DesktopSync }).desktop;
    if (!d?.sync) { toast("Update the desktop app to use Sync now", "error"); return; }
    setBusy(true);
    await d.sync.now();
    // the run takes a few seconds; show what it did
    setTimeout(() => { setBusy(false); router.refresh(); }, 6000);
  };
  return (
    <div className="flex gap-2">
      <Button type="button" variant="primary" disabled={busy} onClick={() => void now()}>{busy ? "Syncing…" : "Sync now"}</Button>
      <Button type="button" variant="secondary" onClick={() => router.refresh()}>Refresh</Button>
    </div>
  );
}

/** Held-back records: try them again now. */
export function RetryHeld() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    const r = await retryHeld({});
    setBusy(false);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(r.data.applied ? `${r.data.applied} went in${r.data.waiting ? `, ${r.data.waiting} still waiting` : ""}` : "Still waiting for the records they point at");
    router.refresh();
  };
  return <Button type="button" variant="secondary" disabled={busy} onClick={() => void go()}>{busy ? "Trying…" : "Try again now"}</Button>;
}
