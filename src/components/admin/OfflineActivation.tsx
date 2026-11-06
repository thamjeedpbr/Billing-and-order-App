"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Field, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { activateOfflineAdmin } from "@/lib/services/platform";
import { copyText } from "./DevicesPanel";

/**
 * Super admin › business › Offline activation (docs/19 §4.3): a shop PC with no internet shows a PC code; the shop
 * sends it (WhatsApp / phone); paste it here and send back the activation code. Renewing works the same way.
 */
export function OfflineActivation({ businessId }: { businessId: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ code: string; nodeCode: string | null; pcName: string | null } | null>(null);
  const go = async (fd: FormData) => {
    setBusy(true);
    const r = await activateOfflineAdmin({ businessId, pcCode: String(fd.get("pcCode") ?? "") });
    setBusy(false);
    if (r.ok) { setOut(r.data); router.refresh(); } else toast(r.error.message, "error");
  };
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-bold">Offline activation <span className="text-[12px] font-normal text-ink-soft">— for a PC with no internet</span></h2>
      <p className="text-[12.5px] text-ink-soft">On the PC: Activate → <b>No internet</b> shows a PC code starting <span className="font-mono">BOPC-</span>. Paste it here, then send the activation code back. The licence runs for the plan&apos;s offline period; renew the same way.</p>
      <form action={go} className="flex flex-col gap-2">
        <Field label="PC code"><Textarea name="pcCode" rows={3} className="font-mono text-[12px]" placeholder="BOPC-…" required /></Field>
        <div><Button type="submit" disabled={busy}>{busy ? "Activating…" : "Make activation code"}</Button></div>
      </form>
      {out && (
        <div className="rounded-md border border-[#c9d9f8] bg-brand-soft p-2 text-[12.5px] text-accent">
          Activation code for {out.pcName ?? "the PC"}{out.nodeCode ? ` (series ${out.nodeCode})` : ""} — send all of it:
          <textarea readOnly rows={4} className="mt-1 w-full rounded border border-[#c9d9f8] bg-white p-1 font-mono text-[11px] text-ink" value={out.code} onFocus={(e) => e.target.select()} />
          <Button type="button" variant="secondary" onClick={() => void copyText(out.code).then((ok) => toast(ok ? "Activation code copied" : "Couldn't copy — select it and press Ctrl+C", ok ? undefined : "error"))}>Copy</Button>
        </div>
      )}
    </Card>
  );
}
