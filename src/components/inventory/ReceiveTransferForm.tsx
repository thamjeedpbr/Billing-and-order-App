"use client";
import { keepFields } from "@/lib/keep-form";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { receiveTransferFormAction } from "@/lib/services/inventory";
import { Alert, Button, Input, LinkButton, Select } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";

type L = { lineId: number; lineNo: number; name: string; sku: string; unit: string; sent: string; lot: string | null; expiry: string | null };
export function ReceiveTransferForm({ id, docNo, from, to, lines: init }: { id: number; docNo: string; from: string; to: string; lines: L[] }) {
  const tz = useTimeZone();
  const [state, formAction, pending] = useActionState(receiveTransferFormAction.bind(null, id), null);
  const router = useRouter();
  useEffect(() => { if (state?.ok) { toast("Transfer received — stock added at destination"); router.push(`/inventory/transfers/${id}`); } }, [state, router, id]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const [lines, setLines] = useState(init.map((l) => ({ ...l, qty: String(Number(l.sent)), reason: "" })));
  const set = (i: number, p: Partial<(typeof lines)[number]>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));
  return (
    <form onSubmit={keepFields(formAction)} data-hotkey-form className="contents">
      <EditorLayout backHref={`/inventory/transfers/${id}`} title={`Receive ${docNo}`} subtitle={`${from} → ${to}`} hints={[["Ctrl+S", "Confirm"], ["Esc", "Cancel"]]}
        side={<SideSection title="Receiving"><p className="text-[12px] text-ink-soft">Enter the quantity actually received per line. Shortages are recorded as discrepancies; the missing units stay out of stock. Batches and costs carry over from the source.</p><Button type="button" variant="secondary" onClick={() => setLines((ls) => ls.map((l) => ({ ...l, qty: String(Number(l.sent)) })))}>All as sent</Button></SideSection>}
        footer={<div className="grid grid-cols-5 gap-2"><LinkButton href={`/inventory/transfers/${id}`} variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" variant="money" disabled={pending} hotkey="Ctrl+S" className="col-span-3">{pending ? "Receiving…" : "Confirm receipt"}</Button></div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th className="w-8 num">#</th><th>Item</th><th>Batch</th><th>Expiry</th><th className="w-24 num">Sent</th><th className="w-28 num">Received</th><th className="w-44">If short: reason</th></tr></thead>
            <tbody>{lines.map((l, i) => (
              <tr key={l.lineId} data-selected={Number(l.qty) < Number(l.sent)}>
                <td className="num text-ink-soft">{l.lineNo}<input type="hidden" name={`lines[${i}].lineId`} value={l.lineId} /></td>
                <td><div className="font-medium">{l.name}</div><div className="font-mono text-[11px] text-ink-soft">{l.sku} · {l.unit}</div></td>
                <td className="font-mono text-[12px]">{l.lot ?? "—"}</td><td className="tabular-nums">{l.expiry ? fmtDate(l.expiry, tz) : "—"}</td>
                <td className="num">{Number(l.sent)}</td>
                <td><Input name={`lines[${i}].quantity`} value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} className="h-[28px] !px-1.5 text-right font-semibold tabular-nums" inputMode="decimal" onFocus={(e) => e.target.select()} /></td>
                <td><Select name={`lines[${i}].reason`} value={l.reason} onChange={(e) => set(i, { reason: e.target.value })} className="!h-[28px] !px-1" disabled={Number(l.qty) >= Number(l.sent)}><option value="">—</option><option value="short">Short</option><option value="damaged">Damaged</option><option value="expired">Expired</option></Select></td>
              </tr>))}</tbody>
          </table>
        </div>
      </EditorLayout>
    </form>
  );
}
