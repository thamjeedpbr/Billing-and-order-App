"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { askOfflineCheck } from "@/lib/services/offline-check";

/** Asks the PC to count its records, then refreshes the page until the answer is in (the PC may be switched off). */
export function OfflineCheckNow({ businessId, deviceId, waiting }: { businessId: number; deviceId: number; waiting: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => router.refresh(), 5_000);
    return () => clearInterval(t);
  }, [waiting, router]);
  const ask = async () => {
    setBusy(true);
    const r = await askOfflineCheck({ businessId, deviceId });
    setBusy(false);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    router.refresh();
  };
  return <>
    {waiting && <span className="text-[12.5px] text-ink-soft">Asked the PC. It answers within a few minutes when it is online.</span>}
    <Button type="button" variant="secondary" disabled={busy} onClick={ask}>{busy ? "Asking…" : waiting ? "Ask again" : "Check now"}</Button>
  </>;
}
