"use client";
import { useEffect } from "react";
import { desktop } from "@/lib/desktop";
import { appPushMovedAction } from "@/app/(app)/settings/order-alerts/device/actions";

/** The Android app: Firebase sometimes gives a tablet a new address, and this person's messages must follow it (docs/41 §7). */
export function PushAddress() {
  useEffect(() => {
    const p = desktop()?.androidPush;
    if (!p) return;
    void (async () => {
      const { address, kept } = await p.state();
      if (!address || !kept || address === kept) return;
      const r = await appPushMovedAction({ from: kept, to: address });
      if (r.ok) await p.keep(r.data.moved ? address : null);
    })().catch(() => {});
  }, []);
  return null;
}
