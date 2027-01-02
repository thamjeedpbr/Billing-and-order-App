"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { saveRecipeInstructions } from "@/lib/services/manufacturing";
import { Alert, Button, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Toggle } from "@/components/store/StoreUI";

/** How to prepare it, and whether the kitchen's slip prints that: saved here without opening the whole recipe. */
export function InstructionsBox({ id, text, print, canSave, kitchenPrint, canSettings }: { id: number; text: string; print: boolean; canSave: boolean; /** the shop's own switch in Settings › POS settings */ kitchenPrint: boolean; canSettings: boolean }) {
  const router = useRouter();
  const [v, setV] = useState({ text, print }), [was, setWas] = useState({ text, print });
  const [err, setErr] = useState<string | null>(null), [busy, start] = useTransition();
  const save = () => start(async () => {
    setErr(null);
    const r = await saveRecipeInstructions({ id, instructions: v.text || null, printInstructions: v.print });
    if (r.ok) { toast("Instructions saved"); setWas(v); router.refresh(); } else setErr(r.error.message);
  });
  return (
    <div className="flex flex-col gap-2">
      <Textarea rows={5} maxLength={5000} value={v.text} readOnly={!canSave} aria-label="How to prepare" onChange={(e) => setV({ ...v, text: e.target.value })} placeholder="Short steps: marinate 20 min, fry on medium, serve hot" />
      <div className="flex items-center justify-between gap-3 text-[13px]"><span>Print on the kitchen slip</span><Toggle label="Print on the kitchen slip" on={v.print} disabled={!canSave} onChange={(on) => setV({ ...v, print: on })} /></div>
      {!kitchenPrint && <p className="text-[12px] text-ink-soft">Kitchen slips leave instructions out for the whole shop. {canSettings ? <Link href="/settings/pos" className="text-brand hover:underline">Turn them on in POS settings</Link> : "The owner can turn them on in POS settings."}</p>}
      {err && <Alert>{err}</Alert>}
      {canSave && <Button type="button" onClick={save} disabled={busy || (v.text === was.text && v.print === was.print)} className="self-start max-sm:w-full">{busy ? "Saving…" : "Save instructions"}</Button>}
    </div>
  );
}
