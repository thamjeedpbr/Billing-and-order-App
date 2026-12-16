"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { Box, Pill } from "@/components/admin/ui";
import type { PcRow } from "@/lib/platform/offline-check";
import { makeCounter, makeShopPc, withdrawPcAsk } from "@/lib/services/offline-pcs";

const SAYS: Record<PcRow["is"], string> = {
  shop: "Shop PC: keeps the data",
  becoming: "Asked to become the shop PC",
  copy: "Keeps a copy of its own",
  direct: "Works straight on the cloud database",
  counter: "Counter of the shop PC",
  idle: "Registered, not in use",
};

/**
 * Super admin › Move to offline, for a company with several PCs (docs/40 §5): make one the shop PC, the others its counters.
 * A PC hears it at its next check with us, and the person there confirms.
 */
export function OfflinePcs({ businessId, rows, locked }: { businessId: number; rows: PcRow[]; /** the website is closed: nothing can be changed now */ locked: boolean }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const shop = rows.find((r) => r.is === "shop"), hasHub = !!shop || rows.some((r) => r.is === "becoming");
  const waiting = rows.some((r) => r.asked || r.is === "becoming");
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => router.refresh(), 10_000);
    return () => clearInterval(t);
  }, [waiting, router]);
  const run = async (fn: () => Promise<{ ok: true } | { ok: false; error: { message: string } }>, said: string) => {
    setBusy(true);
    const r = await fn();
    setBusy(false);
    toast(r.ok ? said : r.error.message, r.ok ? undefined : "error");
    router.refresh();
  };
  const hub = async (r: PcRow) => {
    if (await ask({ title: `Make ${r.label} the shop PC?`, message: "It downloads the whole business and keeps it. Its new bills get their own number series. The other PCs go on working on the cloud database meanwhile. Choose a PC that stays in the shop and is on all day.", confirmLabel: "Make it the shop PC", danger: false }))
      await run(() => makeShopPc({ businessId, deviceId: r.id }), "Asked. The PC must confirm it");
  };
  const counter = async (r: PcRow) => {
    if (await ask({ title: `Make ${r.label} a counter of ${shop!.label}?`, message: "It sends what it still has, then works on the shop PC over the shop Wi-Fi. Both PCs must be on the same Wi-Fi.", confirmLabel: "Make it a counter", danger: false }))
      await run(() => makeCounter({ businessId, deviceId: r.id, hubId: shop!.id }), "Asked. The PC must confirm it");
  };
  return (
    <Box title="The company's PCs">
      <ul className="border-t border-line-soft">
        {rows.map((r) => {
          const asked = r.asked || r.is === "becoming";
          return (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line-soft px-3.5 py-2 last:border-b-0">
              <div className="min-w-0 flex-1 basis-52">
                <p className="text-[13.5px] font-medium">{r.label}</p>
                <p className="text-[12.5px] text-ink-soft">{SAYS[r.is]}{r.is === "copy" && !r.sent ? ", not everything sent" : ""}{r.asked ? ". Asked to become a counter" : ""}</p>
              </div>
              <div className="ml-auto flex items-center gap-2">
                {asked && <Pill tone="soft">Waiting for the PC</Pill>}
                {!locked && asked && <Button type="button" variant="ghost" disabled={busy} onClick={() => void run(() => withdrawPcAsk({ businessId, deviceId: r.id }), "Withdrawn")}>Withdraw</Button>}
                {!locked && !asked && r.is === "direct" && !hasHub && <Button type="button" variant="secondary" disabled={busy} onClick={() => void hub(r)}>Make it the shop PC</Button>}
                {!locked && !asked && shop && (r.is === "direct" || r.is === "copy") && <Button type="button" variant="secondary" disabled={busy} onClick={() => void counter(r)}>Make it a counter</Button>}
              </div>
            </li>
          );
        })}
      </ul>
      {waiting && <p className="border-t border-line-soft px-3.5 py-2 text-[12.5px] text-ink-soft">A PC hears it within an hour when it is online. At once: on that PC, Company › Sync company details. Someone there must confirm. This page updates by itself.</p>}
      {confirmDialog}
    </Box>
  );
}
