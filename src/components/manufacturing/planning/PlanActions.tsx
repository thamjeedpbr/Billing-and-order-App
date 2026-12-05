"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { approvePlan, buyPreviewAction, buyShortages, cancelPlan, closePlan, deletePlan, makeFromPlan, refreshPlan, reopenPlan } from "@/lib/services/planning";
import { Button, Input, LinkButton, Select } from "@/components/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { qty } from "@/lib/format";
import { StepsList } from "./PlanParts";

type Can = { update: boolean; approve: boolean; convert: boolean; cancel: boolean; delete: boolean; make: boolean; buy: boolean };
type R = { ok: true; data?: unknown } | { ok: false; error: { message: string } };

/** Plan page buttons (modules/production-planning.md §Screens D). Make / Buy only once approved. */
export function PlanActions({ id, status, shortCount, open: hasOpenSteps, hasDrafts, can }: { id: number; status: string; shortCount: number; open: boolean; hasDrafts: boolean; can: Can }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [ask, setAsk] = useState<null | "cancel" | "delete" | "close" | "make">(null);
  const [buy, setBuy] = useState(false);
  const run = (fn: () => Promise<R>, ok: string) => start(async () => { const r = await fn(); setAsk(null); if (r.ok) { toast(ok); router.refresh(); } else toast(r.error.message, "error"); });
  const live = status === "approved" || status === "in_production";
  return (<>
    {status === "draft" && can.update && <LinkButton href={`/manufacturing/plans/${id}/edit`} hotkey="F2" data-hotkey="new">Edit</LinkButton>}
    {status === "draft" && can.approve && <Button variant="money" disabled={pending} onClick={() => run(() => approvePlan({ id }), "Plan approved — its materials are held")}>Approve</Button>}
    {live && can.convert && can.make && hasOpenSteps && <Button variant="primary" disabled={pending} onClick={() => setAsk("make")}>Make</Button>}
    {live && can.convert && can.buy && shortCount > 0 && <Button variant="secondary" disabled={pending} onClick={() => setBuy(true)}>Buy shortages ({shortCount})</Button>}
    {status === "approved" && can.approve && <Button variant="ghost" disabled={pending} onClick={() => run(() => reopenPlan({ id }), "Plan back to draft")}>Reopen</Button>}
    {live && can.approve && <Button variant="ghost" disabled={pending} onClick={() => run(() => refreshPlan({ id }), "Numbers worked out again")}>Refresh numbers</Button>}
    <LinkButton href={`/print/plan/${id}`} target="_blank" variant="ghost">Print floor sheet</LinkButton>
    {status !== "draft" && <LinkButton href={`/print/plan/${id}?as=orders`} target="_blank" variant="ghost">Print production orders</LinkButton>}
    {status === "in_production" && can.cancel && <Button variant="ghost" disabled={pending} onClick={() => setAsk("close")}>Close plan</Button>}
    {status !== "done" && status !== "cancelled" && status !== "draft" && can.cancel && <Button variant="ghost" className="!text-red-700" disabled={pending} onClick={() => setAsk("cancel")}>Cancel plan</Button>}
    {status === "draft" && can.delete && <Button variant="ghost" className="!text-red-700" disabled={pending} onClick={() => setAsk("delete")}>Delete</Button>}

    <ConfirmDialog open={ask === "make"} danger={false} title="Make" confirmLabel="Create drafts" pending={pending}
      message="Creates a draft production for every step that has none yet, semi-finished first. Finalise each one on the production screen when it is made; the plan follows."
      onCancel={() => setAsk(null)} onConfirm={() => run(() => makeFromPlan({ id, stepKeys: null }) as Promise<R>, "Draft productions created")} />
    <ConfirmDialog open={ask === "close"} danger={false} title="Close plan" confirmLabel="Close plan" pending={pending}
      message="Marks the plan done as it stands: what is not made yet stops being held. Productions already made stay."
      onCancel={() => setAsk(null)} onConfirm={() => run(() => closePlan({ id }), "Plan closed")} />
    <ConfirmDialog open={ask === "cancel"} title="Cancel plan" confirmLabel="Cancel plan" pending={pending}
      message={hasDrafts ? "Stops holding its materials and discards its draft productions. Finalised productions and purchase orders stay." : "Stops holding its materials. Finalised productions and purchase orders stay."}
      onCancel={() => setAsk(null)} onConfirm={() => run(() => cancelPlan({ id, cancelDrafts: true }), "Plan cancelled")} />
    <ConfirmDialog open={ask === "delete"} title="Delete plan" pending={pending} message="Delete this draft plan?"
      onCancel={() => setAsk(null)} onConfirm={() => start(async () => { const r = await deletePlan({ id }); setAsk(null); if (r.ok) { toast("Plan deleted"); router.push("/manufacturing/plans"); } else toast(r.error.message, "error"); })} />
    {buy && <BuyDialog id={id} onClose={() => setBuy(false)} onDone={() => { setBuy(false); router.refresh(); }} />}
  </>);
}

/** The plan page's steps, each with its own Make button while it has no production. */
export function PlanSteps({ id, steps, sym, showCost, canMake }: { id: number; steps: Parameters<typeof StepsList>[0]["steps"]; sym: string; showCost: boolean; canMake: boolean }) {
  const router = useRouter(); const [, start] = useTransition();
  const make = (key: string) => start(async () => { const r = await makeFromPlan({ id, stepKeys: [key] }); if (r.ok) { toast("Draft production created"); router.refresh(); } else toast(r.error.message, "error"); });
  return <StepsList steps={steps} sym={sym} showCost={showCost} onMake={make} canMake={canMake} />;
}

type Preview = Awaited<ReturnType<typeof buyPreviewAction>>;

/** Buy shortages: one purchase order per supplier, prefilled with the last supplier and price. */
function BuyDialog({ id, onClose, onDone }: { id: number; onClose: () => void; onDone: () => void }) {
  const [p, setP] = useState<Preview | null>(null);
  const [lines, setLines] = useState<Array<{ variationId: number; name: string; unit: string; short: string; on: boolean; contactId: string; quantity: string; unitPrice: string }>>([]);
  const [pending, start] = useTransition();
  const [loaded, setLoaded] = useState(false);
  const [refs, setRefs] = useState<Record<string, string>>({});
  if (!loaded) { setLoaded(true); start(async () => { const r = await buyPreviewAction(id); setP(r); setLines(r.lines.map((l) => ({ ...l, on: true, contactId: l.contactId ? String(l.contactId) : "", quantity: String(Number(l.quantity)), unitPrice: l.unitPrice }))); }); }
  const set = (v: number, patch: Partial<(typeof lines)[number]>) => setLines((ls) => ls.map((l) => (l.variationId === v ? { ...l, ...patch } : l)));
  const chosen = lines.filter((l) => l.on);
  const suppliers = new Set(chosen.map((l) => l.contactId).filter(Boolean)).size;
  const submit = () => start(async () => {
    const r = await buyShortages({ id, refs, lines: chosen.map((l) => ({ variationId: l.variationId, contactId: Number(l.contactId), quantity: Number(l.quantity), unitPrice: Number(l.unitPrice || 0) })) });
    if (r.ok) { toast(`${r.data.made.length} purchase order${r.data.made.length > 1 ? "s" : ""} created: ${r.data.made.map((m) => m.docNo).join(", ")}`); onDone(); } else toast(r.error.message, "error");
  });
  return (
    <Modal title={p ? `Buy shortages — ${p.planNo}` : "Buy shortages"} onClose={onClose} width="w-[820px]">
      {!p ? <p className="py-6 text-center text-ink-soft">Loading…</p> : !lines.length ? <p className="py-6 text-center text-ink-soft">Nothing is short.</p> : <>
        <p className="mb-2 text-[12.5px] text-ink-soft">One purchase order per supplier, status Ordered{p.dueDate ? ", expected the day before the plan is due" : ""}. Receive them as usual on the purchase screen.</p>
        <div className="max-h-[55vh] overflow-auto rounded-md border border-line">
          <table className="dt">
            <thead><tr><th className="w-8" /><th>Material</th><th className="num">Short</th><th className="w-28 num">Buy</th><th className="w-56">Supplier</th><th className="w-28 num">Price</th></tr></thead>
            <tbody>{lines.map((l) => (
              <tr key={l.variationId} className={l.on ? "" : "opacity-50"}>
                <td><input type="checkbox" checked={l.on} onChange={(e) => set(l.variationId, { on: e.target.checked })} /></td>
                <td className="font-medium">{l.name}</td>
                <td className="num text-red-700">{qty(Number(l.short))} {l.unit}</td>
                <td><Input value={l.quantity} onChange={(e) => set(l.variationId, { quantity: e.target.value })} className="!h-[28px] text-right tabular-nums" inputMode="decimal" /></td>
                <td><Select value={l.contactId} onChange={(e) => set(l.variationId, { contactId: e.target.value })} className="!h-[28px]"><option value="">— pick a supplier —</option>{p.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></td>
                <td><Input value={l.unitPrice} onChange={(e) => set(l.variationId, { unitPrice: e.target.value })} className="!h-[28px] text-right tabular-nums" inputMode="decimal" placeholder="0" /></td>
              </tr>))}</tbody>
          </table>
        </div>
        {p.billRequired && suppliers > 0 && <div className="mt-3 flex flex-wrap gap-2">
          <span className="w-full text-[12px] text-ink-soft">Supplier bill no. is required (Settings › Business › Purchases):</span>
          {[...new Set(chosen.map((l) => l.contactId).filter(Boolean))].map((c) => <label key={c} className="flex items-center gap-1.5 text-[12.5px]">{p.suppliers.find((x) => String(x.id) === c)?.name}
            <Input value={refs[c] ?? ""} onChange={(e) => setRefs((r) => ({ ...r, [c]: e.target.value }))} className="!h-[28px] w-36" /></label>)}
        </div>}
      </>}
      <div className="mt-4 flex items-center justify-end gap-2">
        {chosen.some((l) => !l.contactId) && <span className="mr-auto text-[12px] text-red-700">Pick a supplier for every ticked line</span>}
        <Button type="button" variant="secondary" onClick={onClose}>Close</Button>
        <Button type="button" variant="primary" disabled={pending || !chosen.length || chosen.some((l) => !l.contactId || !(Number(l.quantity) > 0)) || (!!p?.billRequired && chosen.some((l) => !refs[l.contactId]?.trim()))} onClick={submit}>Create {suppliers || ""} purchase order{suppliers === 1 ? "" : "s"}</Button>
      </div>
    </Modal>
  );
}
