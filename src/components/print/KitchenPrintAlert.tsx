"use client";
import { useCallback, useEffect, useState } from "react";
import { useLiveUpdates } from "@/lib/live-client";
import type { LiveChannel } from "@/lib/live";
import { settleKitchenPrint } from "@/lib/services/print-actions";
import { poll } from "@/lib/poll";

type Problem = { id: number; kind: string; printer: string; error: string | null; at: Date | string; token: string | null; status: string };

/**
 * "Kitchen ticket not printed" (kitchen-orders.md §3): a ticket that failed for good, or still waits after 90 s, shows
 * here on the counter so staff can retry, or tell the kitchen by hand and dismiss it. Follows the location's live channel.
 */
export function KitchenPrintAlert({ channel, locationId }: { channel: LiveChannel | null; locationId: number }) {
  const [rows, setRows] = useState<Problem[]>([]);
  const load = useCallback(async () => {
    const r = await poll<Problem[]>("kitchen-print", { locationId }).catch(() => null); // a GET: never holds up a Bill
    if (r) setRows(r);
  }, [locationId]);
  useEffect(() => {
    // first look on mount (the state is set after the server answers, not synchronously)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    // a stuck ticket only becomes a problem after 90 s, when nothing may ping — look again now and then. With a live
    // channel, useLiveUpdates' safety poll already does that (30 s, 8 s while the channel is down): a second timer here
    // only doubled every tablet's requests.
    if (channel?.topic && channel.url && channel.key) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000);
    return () => clearInterval(t);
  }, [load, channel?.topic, channel?.url, channel?.key]);
  useLiveUpdates(channel, () => void load());
  if (!rows.length) return null;
  const act = async (id: number, how: "retry" | "dismiss") => { await settleKitchenPrint({ jobId: id, how }); void load(); };
  return (
    <div className="fixed bottom-3 left-3 z-40 w-[min(420px,calc(100vw-1.5rem))] rounded-lg border border-red-300 bg-red-50 p-3 text-[12.5px] shadow-lg">
      <div className="mb-1 font-semibold text-red-800">🖨 {rows.every((r) => r.kind === "bill" || r.kind === "test") ? "Not printed" : "Kitchen ticket not printed"} ({rows.length})</div>
      <ul className="flex max-h-48 flex-col gap-1.5 overflow-auto">
        {rows.map((r) => (
          <li key={r.id} className="flex items-start justify-between gap-2">
            <span>
              <b>{r.kind === "void" ? "Cancel slip" : r.kind === "test" ? "Test page" : r.kind === "bill" ? "Receipt" : "Ticket"}{r.token ? ` · Token ${r.token}` : ""}</b> on {r.printer}
              <span className="block text-[11.5px] text-red-700">{r.error ?? "No PC at the shop has printed it yet — is the desktop app running?"}</span>
            </span>
            <span className="flex shrink-0 gap-1">
              <button className="rounded border border-red-300 bg-white px-2 py-0.5 hover:bg-red-100" onClick={() => void act(r.id, "retry")}>Retry</button>
              <button className="rounded border border-line bg-white px-2 py-0.5 hover:bg-zinc-100" title="Told the kitchen another way" onClick={() => void act(r.id, "dismiss")}>Dismiss</button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
