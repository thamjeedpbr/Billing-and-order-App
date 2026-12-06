"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { savePlSplit } from "@/lib/services/report-settings-actions";
import { PL_SPLIT_LABELS, PL_SPLIT_RULES } from "@/lib/pl-modules";

/** Profit & loss › By module: how shared costs are split by default, and the fixed percentages (business setting). */
export function PlSplitForm({ split, fixed, modules }: { split: string; fixed: Record<string, number | undefined>; modules: Array<{ value: string; label: string }> }) {
  const router = useRouter();
  const [rule, setRule] = useState(split);
  const [pct, setPct] = useState<Record<string, string>>(Object.fromEntries(modules.map((m) => [m.value, fixed[m.value] != null ? String(fixed[m.value]) : ""])));
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const total = modules.reduce((a, m) => a + (Number(pct[m.value]) || 0), 0);
  function save() {
    setErr(null);
    start(async () => {
      const r = await savePlSplit({ split: rule, fixed: Object.fromEntries(modules.map((m) => [m.value, Number(pct[m.value]) || 0])) } as never);
      if (r.ok) { toast("Split saved"); router.refresh(); } else setErr(r.error.fieldErrors?.fixed?.[0] ?? r.error.message);
    });
  }
  return (
    <div className="mt-4 rounded-[10px] border border-line bg-zebra p-3">
      <div className="mb-2 text-[13px] font-semibold text-ink">Default split</div>
      <Field label="Split shared costs by">
        <Select value={rule} onChange={(e) => setRule(e.target.value)}>{PL_SPLIT_RULES.map((r) => <option key={r} value={r}>{PL_SPLIT_LABELS[r]}</option>)}</Select>
      </Field>
      {rule === "fixed" && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          {modules.map((m) => (
            <Field key={m.value} label={`${m.label} %`}>
              <Input inputMode="decimal" value={pct[m.value] ?? ""} onChange={(e) => setPct({ ...pct, [m.value]: e.target.value })} className="text-right tabular-nums" />
            </Field>
          ))}
          <div className={`col-span-2 text-right text-[12px] ${Math.abs(total - 100) < 0.01 ? "text-ink-soft" : "text-stop"}`}>Total {total.toFixed(2)}% — must be 100%</div>
        </div>
      )}
      {err && <p className="mt-2 text-[12.5px] text-stop">{err}</p>}
      <div className="mt-3 flex justify-end"><Button onClick={save} disabled={pending}>{pending ? "Saving…" : "Save"}</Button></div>
    </div>
  );
}
