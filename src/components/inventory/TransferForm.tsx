"use client";
import { keepFields } from "@/lib/keep-form";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { transferFormAction } from "@/lib/services/inventory";
import { Alert, Button, Field, Input, Kbd, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { ProductPicker, type PickedVariation } from "@/components/documents/ProductPicker";
import { BatchPicker } from "./BatchPicker";
import { ReturnUnits } from "./ReturnUnits";
import { stockUnitsAction } from "@/lib/services/serial-actions";

type Opt = { id: number; name: string };
type L = { key: string; variationId: number; name: string; sku: string; unit: string; quantity: string; layerId: string; note: string; serialised: boolean; serials: string[] };

export function TransferForm({ locations, allLocations, defaultLocationId, canSend }: { locations: Opt[]; allLocations: Opt[]; defaultLocationId: number | null; canSend: boolean }) {
  const [state, formAction, pending] = useActionState(transferFormAction, null);
  const router = useRouter();
  useEffect(() => { if (state?.ok) { toast(`Transfer ${state.data.docNo} saved`); router.push(`/inventory/transfers/${state.data.id}`); } }, [state, router]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const [from, setFrom] = useState<number | null>(defaultLocationId);
  const [to, setTo] = useState<number | null>(allLocations.find((l) => l.id !== defaultLocationId)?.id ?? null);
  const [mode, setMode] = useState<"send" | "draft">(canSend ? "send" : "draft");
  const [lines, setLines] = useState<L[]>([]);
  const set = (k: string, p: Partial<L>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...p } : l)));
  const add = (v: PickedVariation, q?: string) => setLines((ls) => [...ls, { key: `${v.variationId}-${Date.now()}`, variationId: v.variationId, name: v.name + (v.variation !== "DEFAULT" ? ` - ${v.variation}` : ""), sku: v.sku, unit: v.unit ?? "", quantity: q ?? "1", layerId: "", note: "", serialised: !!v.serialised, serials: [] }]);
  return (
    <form onSubmit={keepFields(formAction)} data-hotkey-form className="contents">
      <EditorLayout backHref="/inventory/transfers" title="Stock transfer" subtitle="Send = stock leaves the source now; the destination receives it later" hints={[["F3", "Find product"], ["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Route">
            <Field label="From" required error={err?.fieldErrors?.fromLocationId}><Select name="fromLocationId" value={from ?? ""} onChange={(e) => setFrom(Number(e.target.value) || null)} required>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
            <Field label="To" required error={err?.fieldErrors?.toLocationId}><Select name="toLocationId" value={to ?? ""} onChange={(e) => setTo(Number(e.target.value) || null)} required><option value="">—</option>{allLocations.filter((l) => l.id !== from).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
            <div className="grid grid-cols-2 gap-2"><Field label="Date" required><Input type="date" name="docDate" defaultValue={new Date().toISOString().slice(0, 10)} required /></Field><Field label="Expected arrival"><Input type="date" name="expectedAt" /></Field></div>
            <div className="grid grid-cols-2 gap-2"><Field label="Reference / vehicle"><Input name="referenceNo" /></Field><Field label="Transport charge" hint="For your records — enter the bill as an expense"><Input name="shippingCharges" inputMode="decimal" className="text-right" /></Field></div>
          </SideSection>
          <SideSection title="Notes"><Textarea name="notes" rows={2} /></SideSection>
          <SideSection title="Save as">
            <input type="hidden" name="send" value={mode} />
            <div className="flex gap-1"><Button type="button" variant={mode === "send" ? "primary" : "secondary"} disabled={!canSend} onClick={() => setMode("send")} className="flex-1">Send now</Button><Button type="button" variant={mode === "draft" ? "primary" : "secondary"} onClick={() => setMode("draft")} className="flex-1">Draft</Button></div>
          </SideSection>
        </>}
        footer={<div className="grid grid-cols-5 gap-2"><LinkButton href="/inventory/transfers" variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" disabled={pending || !lines.length || !to} hotkey="Ctrl+S" className="col-span-3">{pending ? "Saving…" : mode === "send" ? "Send transfer" : "Save draft"}</Button></div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
        <div className="mb-3"><ProductPicker onPick={add} autoFocus /></div>
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th className="w-8 num">#</th><th>Item</th><th className="w-24 num">Qty</th><th className="w-64">Batch at source</th><th>Note</th><th className="w-8" /></tr></thead>
            <tbody>
              {lines.length === 0 && <tr><td colSpan={6} className="py-8 text-center text-ink-soft"><span className="sm:hidden">Search above and tap a product</span><span className="max-sm:hidden">Search a product and press <Kbd>Enter</Kbd></span>.</td></tr>}
              {lines.map((l, i) => (
                <tr key={l.key}>
                  <td className="num text-ink-soft">{i + 1}<input type="hidden" name={`lines[${i}].variationId`} value={l.variationId} /></td>
                  <td><div className="font-medium">{l.name}</div><div className="font-mono text-[11px] text-ink-soft">{l.sku} · {l.unit}</div></td>
                  <td><Input name={`lines[${i}].quantity`} value={l.quantity} onChange={(e) => set(l.key, { quantity: e.target.value })} className="h-[28px] !px-1.5 text-right font-semibold tabular-nums" inputMode="decimal" onFocus={(e) => e.target.select()} /></td>
                  <td>{l.serialised
                    ? (from ? <ReturnUnits name={`lines[${i}].serials`} label="Which units?" value={l.serials} qty={Number(l.quantity) || 0} exclude={lines.filter((x) => x.key !== l.key).flatMap((x) => x.serials)} load={(q) => stockUnitsAction(l.variationId, from, "transfer", q)} onChange={(v) => set(l.key, { serials: v, quantity: String(v.length || l.quantity) })} /> : null)
                    : <BatchPicker variationId={l.variationId} locationId={from} name={`lines[${i}].layerId`} value={l.layerId} onChange={(v) => set(l.key, { layerId: v })} />}</td>
                  <td><Input name={`lines[${i}].note`} value={l.note} onChange={(e) => set(l.key, { note: e.target.value })} className="!h-[28px]" /></td>
                  <td className="!px-1 text-center"><button type="button" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="rounded px-1.5 text-ink-soft hover:bg-red-50 hover:text-red-700">✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </EditorLayout>
    </form>
  );
}
