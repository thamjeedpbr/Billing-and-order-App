"use client";
import { keepFields } from "@/lib/keep-form";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { receiveFormAction } from "@/lib/services/purchases";
import { Alert, Badge, Button, Field, Input, LinkButton } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { fmt, nowLocal } from "@/components/documents/money";
import { SerialEntry } from "@/components/inventory/SerialEntry";

export type ReceiveLine = { lineId: number; lineNo: number; name: string; sku: string; unit: string; ordered: string; received: string; unitCost: string; lotNumber: string; mfgDate: string; expiryDate: string; trackBatches: boolean; trackExpiry: boolean; serialised?: boolean; /** the product doesn't track stock: receiving adds nothing */ noStock?: boolean; sellPriceInc: string; currentSell: string };

export function ReceiveForm({ id, docNo, supplier, location, lines: initial, sym }: { id: number; docNo: string; supplier: string; location: string; lines: ReceiveLine[]; sym: string }) {
  const [state, formAction, pending] = useActionState(receiveFormAction.bind(null, id), null);
  const router = useRouter();
  useEffect(() => { if (state?.ok) { const un = state.data.untracked; if (un.length) toast(`Received, but not added to stock: ${un.slice(0, 3).join(", ")}${un.length > 3 ? ` and ${un.length - 3} more` : ""}. Track stock is off.`, "error"); else toast(state.data.status === "received" ? "Stock received — batches created" : "Partially received"); router.push(`/purchases/${id}?received=1`); } }, [state, router, id]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const [now] = useState(nowLocal);
  const [lines, setLines] = useState(initial.map((l) => ({ ...l, qtyNow: String(Math.max(0, Number(l.ordered) - Number(l.received))), serials: [] as string[] })));
  const anySerial = lines.some((l) => l.serialised);
  // every phone line needs one IMEI per unit before Confirm (docs/25 M0)
  const short = lines.filter((l) => l.serialised && Number(l.qtyNow) > 0 && l.serials.length !== Number(l.qtyNow));
  const set = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const value = lines.reduce((a, l) => a + Number(l.qtyNow || 0) * Number(l.unitCost || 0), 0);
  const num = "h-[28px] !px-1.5 text-right tabular-nums";
  return (
    <form onSubmit={keepFields(formAction)} data-hotkey-form className="contents">
      <EditorLayout backHref={`/purchases/${id}`} title={`Receive ${docNo}`} subtitle={`${supplier} → ${location}`} hints={[["Ctrl+S", "Confirm"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Receipt">
            <Field label="Received on" required><Input type="datetime-local" name="receivedAt" defaultValue={now} required /></Field>
            <Button type="button" variant="secondary" onClick={() => setLines((ls) => ls.map((l) => ({ ...l, qtyNow: String(Math.max(0, Number(l.ordered) - Number(l.received))) })))}>Receive all as ordered</Button>
          </SideSection>
          <SideSection title="What happens">
            <ul className="list-disc pl-4 text-[12px] text-ink-soft"><li>Each line becomes a stock batch (FIFO cost layer) at <b>{location}</b>.</li><li>Shipping/other charges are added to cost proportionally.</li><li>Product purchase price is updated; selling price only if you fill it.</li><li>Short quantities stay open — receive the rest later.</li>{anySerial && <li>Phones: one IMEI per unit; each phone keeps its own cost.</li>}</ul>
          </SideSection>
        </>}
        footer={<div className="flex flex-col gap-2">
          <div className="flex items-end justify-between"><span className="text-[12.5px] font-semibold text-ink-soft">Value received now</span><span className="text-[22px] font-semibold leading-none tabular-nums text-accent">{fmt(value, sym)}</span></div>
          <div className="grid grid-cols-5 gap-2"><LinkButton href={`/purchases/${id}`} variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" variant="money" disabled={pending || short.length > 0} title={short.length ? `Scan the IMEIs for line ${short.map((l) => l.lineNo).join(", ")}` : undefined} hotkey="Ctrl+S" className="col-span-3">{pending ? "Receiving…" : "Confirm receipt"}</Button></div>
        </div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th className="w-8 num">#</th><th>Item</th><th className="w-20 num">Ordered</th><th className="w-20 num">Already</th><th className="w-24 num">Receive now</th><th className="w-28 num">Unit cost</th><th className="w-36">Batch no.</th><th className="w-36">Mfg date</th><th className="w-36">Expiry</th><th className="w-28 num">New sell price</th>{anySerial && <th>IMEI / serial numbers</th>}</tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.lineId} data-selected={Number(l.qtyNow) > 0}>
                  <td className="num text-ink-soft">{l.lineNo}<input type="hidden" name={`lines[${i}].lineId`} value={l.lineId} /></td>
                  <td><div className="font-medium">{l.name}</div><div className="font-mono text-[11px] text-ink-soft">{l.sku} · {l.unit} {l.trackBatches && <Badge tone="amber">batch</Badge>} {l.trackExpiry && <Badge tone="blue">expiry</Badge>} {l.serialised && <Badge tone="blue">IMEI</Badge>} {l.noStock && <span title="This product doesn't track stock: receiving it adds nothing to stock. Turn on Track stock on the product first."><Badge tone="amber">no stock</Badge></span>}</div></td>
                  <td className="num">{Number(l.ordered)}</td>
                  <td className="num text-ink-soft">{Number(l.received) || "—"}</td>
                  <td><Input name={`lines[${i}].quantity`} value={l.qtyNow} onChange={(e) => set(i, { qtyNow: e.target.value })} className={`${num} font-semibold`} inputMode="decimal" onFocus={(e) => e.target.select()} /></td>
                  <td><Input name={`lines[${i}].unitCost`} value={l.unitCost} onChange={(e) => set(i, { unitCost: e.target.value })} className={num} inputMode="decimal" /></td>
                  <td><Input name={`lines[${i}].lotNumber`} value={l.lotNumber} onChange={(e) => set(i, { lotNumber: e.target.value })} className="!h-[28px] font-mono" placeholder={l.trackBatches ? "required" : "optional"} required={l.trackBatches && Number(l.qtyNow) > 0} /></td>
                  <td><Input type="date" name={`lines[${i}].mfgDate`} value={l.mfgDate} onChange={(e) => set(i, { mfgDate: e.target.value })} className="!h-[28px]" /></td>
                  <td><Input type="date" name={`lines[${i}].expiryDate`} value={l.expiryDate} onChange={(e) => set(i, { expiryDate: e.target.value })} className="!h-[28px]" required={l.trackExpiry && Number(l.qtyNow) > 0 && !l.mfgDate} /></td>
                  <td><Input name={`lines[${i}].updateSellPrice`} value={l.sellPriceInc} onChange={(e) => set(i, { sellPriceInc: e.target.value })} className={num} inputMode="decimal" placeholder={`now ${Number(l.currentSell)}`} /></td>
                  {anySerial && <td>{l.serialised ? <SerialEntry name={`lines[${i}].serials`} value={l.serials} onChange={(v) => set(i, { serials: v })} need={Number(l.qtyNow) || 0} /> : <span className="text-[12px] text-ink-soft">No serials</span>}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </EditorLayout>
    </form>
  );
}
