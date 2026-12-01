"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Checkbox, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import type { ScaleModuleSettings } from "@/lib/scales/types";
import { saveScaleModuleSettingsAction } from "@/app/(app)/scales/actions";

/** docs/35 — the first code given to new scale items, and whether price changes go to the scales by themselves. */
export function ScaleModuleForm({ value }: { value: ScaleModuleSettings }) {
  const router = useRouter();
  const [v, setV] = useState(value);
  const [err, setErr] = useState<string | undefined>();
  const [busy, start] = useTransition();
  return (
    <Card className="flex flex-col gap-3">
      <h2>Scale codes and sending</h2>
      <div className="w-60"><Field label="First scale code" hint="New scale items get the next free code from here" error={err ? [err] : undefined}>
        <Input inputMode="numeric" value={v.pluStart} onChange={(e) => setV({ ...v, pluStart: Number(e.target.value.replace(/\D/g, "")) || 1 })} />
      </Field></div>
      <Checkbox label="Send price and item changes to the network and folder scales by themselves" checked={v.autoSend} onChange={(e) => setV({ ...v, autoSend: e.target.checked })} />
      <p className="text-[12.5px] text-ink-soft">The shop PC checks every minute or so and sends only what changed. A scale&apos;s first send is always done by a person (Overview › Send all). A scale that fails is tried again after 15 minutes. Export-file scales are never sent automatically.</p>
      <div><Button type="button" disabled={busy} onClick={() => start(async () => {
        setErr(undefined);
        const r = await saveScaleModuleSettingsAction(v);
        if (!r.ok) { setErr(r.error.fieldErrors?.pluStart?.[0] ?? r.error.message); return; }
        toast("Scale settings saved"); router.refresh();
      })}>{busy ? "Saving…" : "Save"}</Button></div>
    </Card>
  );
}
