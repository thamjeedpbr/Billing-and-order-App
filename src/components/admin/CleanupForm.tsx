"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { cleanupRun } from "@/lib/services/db-size-actions";
import type { CleanupKey, CleanupPreview } from "@/lib/services/db-cleanup";
import { fmtBytes } from "./SizeBar";

/** Super admin › business › Data › Clean up (docs/29 §5a): tick housekeeping kinds, see the space, remove. */
export function CleanupForm({ businessId, rows }: { businessId: number; rows: CleanupPreview[] }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  // ticked by default: everything with rows except the unfinished carts (someone may still want one)
  const [on, setOn] = useState<Set<CleanupKey>>(() => new Set(rows.filter((r) => r.rows > 0 && r.key !== "drafts" && r.key !== "wa_messages").map((r) => r.key)));
  const [busy, setBusy] = useState(false);
  const picked = useMemo(() => rows.filter((r) => on.has(r.key) && r.rows > 0), [rows, on]);
  const bytes = picked.reduce((a, r) => a + r.bytes, 0);
  const toggle = (k: CleanupKey) => setOn((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  const go = async () => {
    if (!picked.length) return;
    if (!(await ask({ title: `Remove ${picked.length === 1 ? picked[0]!.label.toLowerCase() : `${picked.length} kinds of data`}?`, message: `${picked.map((p) => `${p.label}: ${p.rows.toLocaleString("en-IN")} rows`).join(" · ")}. This can't be undone${picked.some((p) => p.key === "old_log") ? " (old log lines are saved to a file first)" : ""}.`, confirmLabel: "Remove", danger: true }))) return;
    setBusy(true);
    const r = await cleanupRun({ businessId, keys: picked.map((p) => p.key) });
    setBusy(false);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    const total = Object.values(r.data).reduce((a, n) => a + (n ?? 0), 0);
    toast(`${total.toLocaleString("en-IN")} rows removed`);
    router.refresh();
  };

  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <p className="text-[13.5px] text-ink-soft">Ticked rows free about <b className="text-ink">{fmtBytes(bytes)}</b>. The space is reused by new rows; the database file itself doesn&apos;t shrink.</p>
        <Button type="button" variant="danger" className="ml-auto" disabled={busy || !picked.length} onClick={() => void go()}>{busy ? "Removing…" : `Remove ticked (${fmtBytes(bytes)})`}</Button>
      </div>
      <section className="rounded-[10px] border border-line bg-white">
        <table className="dt">
          <thead><tr><th className="w-[34px]" /><th>Data</th><th>Rule</th><th className="num">Rows</th><th className="num">Space</th><th>What you lose</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.key} className={r.rows ? "cursor-pointer" : "text-ink-soft"} onClick={() => r.rows && toggle(r.key)}>
              <td><input type="checkbox" aria-label={r.label} checked={on.has(r.key) && r.rows > 0} disabled={!r.rows} onChange={() => toggle(r.key)} onClick={(e) => e.stopPropagation()} /></td>
              <td className="font-semibold">{r.label}</td>
              <td>{r.rule}</td>
              <td className="num">{r.rows.toLocaleString("en-IN")}</td>
              <td className="num">{r.rows ? (r.bytes < 1024 * 1024 ? "< 1 MB" : fmtBytes(r.bytes)) : "—"}</td>
              <td>{r.lose}</td>
            </tr>
          ))}</tbody>
        </table>
      </section>
      {confirmDialog}
    </>
  );
}
