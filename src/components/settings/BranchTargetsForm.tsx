"use client";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { saveBranchTargets } from "@/app/(app)/settings/locations/targets/actions";
import { TARGET_INFO, monthLabel, monthTarget, standingTarget, type BranchTargets, type TargetMetric } from "@/lib/branch-targets";
import { qty } from "@/lib/format";

type Branch = { id: number; name: string; targets: BranchTargets | null };
type Values = Record<string, string>;
const key = (id: number, m: TargetMetric) => `${id}.${m}`;
const plain = (v: string | null) => (v ? v.replace(/\.00$/, "") : "");

/** One table, a row per branch and a column per module. "Every month" is the usual target; a month can have its own. */
export function BranchTargetsForm({ branches, metrics, months, now, sym }: { branches: Branch[]; metrics: TargetMetric[]; months: string[]; now: string; sym: string }) {
  const router = useRouter();
  const [month, setMonth] = useState("");
  const saved = useMemo<Values>(() => Object.fromEntries(branches.flatMap((b) => metrics.map((m) => [key(b.id, m), plain(month ? monthTarget(b.targets, m, month) : standingTarget(b.targets, m, now))]))), [branches, metrics, month, now]);
  const [typed, setTyped] = useState<Values>({});
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const at = (k: string) => typed[k] ?? saved[k] ?? "";
  const dirty = Object.keys(typed).some((k) => typed[k] !== saved[k]);
  const total = (m: TargetMetric) => branches.reduce((a, b) => a + (Number(at(key(b.id, m))) || 0), 0);

  function pick(v: string) {
    if (dirty && !window.confirm("The targets you changed are not saved. Leave them?")) return;
    setTyped({}); setErrors({}); setMessage(null); setMonth(v);
  }
  function save(e: React.FormEvent) {
    e.preventDefault();
    setErrors({}); setMessage(null);
    start(async () => {
      const r = await saveBranchTargets({ month: month || null, rows: branches.map((b) => ({ id: b.id, values: Object.fromEntries(metrics.map((m) => [m, at(key(b.id, m)).trim()])) })) });
      if (r.ok) { toast("Targets saved"); setTyped({}); router.refresh(); }
      else { setErrors(r.error.fieldErrors ?? {}); setMessage(r.error.message); }
    });
  }
  return (
    <form onSubmit={save} data-hotkey-form>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Select value={month} onChange={(e) => pick(e.target.value)} className="!w-56 max-sm:!w-full" aria-label="Month">
          <option value="">Every month</option>
          {months.map((m) => <option key={m} value={m}>Only {monthLabel(m)}{branches.some((b) => b.targets?.only?.[m]) ? " (has its own)" : ""}</option>)}
        </Select>
        <Button type="submit" disabled={pending || !dirty} hotkey="Ctrl+S" className="ml-auto max-sm:order-last max-sm:hidden">{pending ? "Saving…" : "Save"}</Button>
      </div>
      {message && <div className="mb-2"><Alert>{message}</Alert></div>}
      <div className="overflow-auto rounded-[10px] border border-line bg-white">
        {/* headings aren't "num": the phone cards would lift the last box beside the branch's name, without its label */}
        <table className="dt">
          <thead><tr><th>Branch</th>{metrics.map((m) => <th key={m} className="!text-right">{TARGET_INFO[m].label} ({TARGET_INFO[m].count ? "jobs" : sym})</th>)}</tr></thead>
          <tbody>
            {branches.map((b) => (
              <tr key={b.id}>
                <td className="font-medium">{b.name}</td>
                {metrics.map((m) => { const k = key(b.id, m), err = errors[k]?.[0]; return (
                  <td key={m} className="num">
                    <Input value={at(k)} onChange={(e) => setTyped({ ...typed, [k]: e.target.value.replace(/[^\d.]/g, "") })} inputMode={TARGET_INFO[m].count ? "numeric" : "decimal"} placeholder="No target"
                      aria-label={`${TARGET_INFO[m].label}, ${b.name}`} aria-invalid={!!err} className="ml-auto !w-32 text-right tabular-nums" />
                    {err && <div className="text-[12px] text-stop">{err}</div>}
                  </td>); })}
              </tr>
            ))}
          </tbody>
          {branches.length > 1 && <tfoot><tr><td className="border-t-2 border-line bg-zebra px-3 py-2.5 font-semibold">All branches</td>{metrics.map((m) => <td key={m} className="num border-t-2 border-line bg-zebra px-3 py-2.5 font-semibold tabular-nums">{total(m) ? qty(total(m)) : "—"}</td>)}</tr></tfoot>}
        </table>
      </div>
      <p className="mt-2 px-1 text-[12.5px] text-ink-soft">&ldquo;Every month&rdquo; is the usual target, from {monthLabel(now)} on. Pick one month to give it a different target, for a festival or a slow month.</p>
      <Button type="submit" disabled={pending || !dirty} className="mt-3 w-full sm:hidden">{pending ? "Saving…" : "Save"}</Button>
    </form>
  );
}
