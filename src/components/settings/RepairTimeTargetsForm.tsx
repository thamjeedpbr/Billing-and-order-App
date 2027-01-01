"use client";
import { useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Alert, Button, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { saveRepairTimeTargets } from "@/app/(app)/settings/locations/targets/actions";

/** Settings › Branch targets › Repair time targets: two "within N days, for P% of repairs" lines, the same for every branch. */
export function RepairTimeTargetsForm({ initial, reportHref }: { initial: Array<{ days: number; pct: number }>; reportHref: string | null }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const saved = initial.map((t) => ({ days: String(t.days), pct: String(t.pct) }));
  const [typed, setTyped] = useState<typeof saved | null>(null);
  const [errors, setErrors] = useState<Record<string, string[]>>({}); const [message, setMessage] = useState<string | null>(null);
  const v = typed ?? saved, dirty = typed !== null && JSON.stringify(typed) !== JSON.stringify(saved);
  const set = (i: number, k: "days" | "pct", x: string) => setTyped(v.map((t, n) => (n === i ? { ...t, [k]: x.replace(/\D/g, "").slice(0, 3) } : t)));
  const save = (e: FormEvent) => {
    e.preventDefault(); setErrors({}); setMessage(null);
    start(async () => {
      const r = await saveRepairTimeTargets({ targets: v.map((t) => ({ days: t.days === "" ? null : t.days, pct: t.pct === "" ? null : t.pct })) });
      if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); setMessage(r.error.message); return; }
      toast("Repair time targets saved"); setTyped(null); router.refresh();
    });
  };
  const box = (i: number, k: "days" | "pct", label: string) => <Input value={v[i]![k]} onChange={(e) => set(i, k, e.target.value)} inputMode="numeric" aria-label={`${label}, target ${i + 1}`} aria-invalid={!!errors[`targets.${i}.${k}`]} className="!w-16 text-center tabular-nums" />;
  return (
    <form onSubmit={save} className="gbox mt-4 flex flex-col gap-2.5">
      <h2 className="text-[15px] font-semibold">Repair time targets</h2>
      {v.map((_, i) => {
        const err = errors[`targets.${i}.days`]?.[0] ?? errors[`targets.${i}.pct`]?.[0];
        return (
          <div key={i}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[14px]"><span>Completed within</span>{box(i, "days", "Days")}<span>days, for</span>{box(i, "pct", "% of repairs")}<span>% of repairs</span></div>
            {err && <p className="mt-0.5 text-[12.5px] text-stop">{err}</p>}
          </div>
        );
      })}
      <p className="text-[12.5px] text-ink-soft">Counted from the day the item came in to the day it was ready. The same for every branch.{reportHref && <> See <Link href={reportHref} className="text-accent hover:underline">Repair time by branch</Link>.</>}</p>
      {message && <Alert>{message}</Alert>}
      <div><Button type="submit" disabled={pending || !dirty} className="max-sm:w-full">{pending ? "Saving…" : "Save repair targets"}</Button></div>
    </form>
  );
}
