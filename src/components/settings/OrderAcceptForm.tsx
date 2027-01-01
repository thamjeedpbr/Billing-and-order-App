"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Icon } from "@/components/shell/icons";
import { Toggle } from "@/components/store/StoreUI";
import { MAX_REASONS, type OrderAccept } from "@/lib/order-alerts";
import { saveOrderAccept } from "@/lib/services/order-actions";
import { Radio, Row, Rows } from "./SettingRows";

export function OrderAcceptForm({ initial, store }: { initial: OrderAccept; store: boolean }) {
  const router = useRouter();
  const [v, setV] = useState(initial); const [err, setErr] = useState<string | null>(null); const [busy, start] = useTransition();
  const set = (p: Partial<OrderAccept>) => setV((x) => ({ ...x, ...p }));
  const save = () => start(async () => {
    setErr(null);
    const next = { ...v, reasons: v.reasons.map((r) => r.trim()).filter(Boolean) };
    const r = await saveOrderAccept(next);
    if (r.ok) { setV(next); toast("Saved"); router.refresh(); } else setErr(r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(" ") : r.error.message);
  });
  return (
    <form className="max-w-[640px]" onSubmit={(e) => { e.preventDefault(); save(); }}>
      {store && <Rows title="Online orders">
        <Row as="label" label="Staff accept each one" hint="The order waits in New"><Radio name="online" checked={v.online === "staff"} onChange={() => set({ online: "staff" })} /></Row>
        <Row as="label" label="Accept by itself" hint="Goes straight to Preparing and still rings once. An order to be paid online waits for the payment"><Radio name="online" checked={v.online === "auto"} onChange={() => set({ online: "auto" })} /></Row>
      </Rows>}
      <Rows title="Orders taken by staff">
        <Row as="label" label="Straight to Preparing"><Radio name="staff" checked={v.staff === "auto"} onChange={() => set({ staff: "auto" })} /></Row>
        <Row as="label" label="Wait for Accept" hint="For shops where another person decides. The kitchen gets it after Accept"><Radio name="staff" checked={v.staff === "staff"} onChange={() => set({ staff: "staff" })} /></Row>
      </Rows>
      <Rows title="When accepting">
        <Row label="Ask how long it takes" hint="Sets the time the order will be ready"><Toggle label="Ask how long it takes" on={v.askTime} onChange={(askTime) => set({ askTime })} /></Row>
        {v.askTime && <Row as="label" label="Usual time, in minutes" hint="Used when an order is accepted without opening it"><Input type="number" min={1} max={600} value={v.minutes || ""} onChange={(e) => set({ minutes: Number(e.target.value) })} className="!w-24 text-center" /></Row>}
      </Rows>
      <Rows title="Payment">
        <Row label="Walk-in orders can be given unpaid" hint="Staff choose on each order: take the money, or hand it over and mark it paid later"><Toggle label="Walk-in orders can be given unpaid" on={v.walkInUnpaid} onChange={(walkInUnpaid) => set({ walkInUnpaid })} /></Row>
      </Rows>
      <Rows title="Reasons to reject">
        {v.reasons.map((r, i) => (
          <div key={i} className="flex items-center gap-2 border-b border-line-soft py-2"><Input value={r} maxLength={80} aria-label={`Reason ${i + 1}`} onChange={(e) => set({ reasons: v.reasons.map((x, j) => (j === i ? e.target.value : x)) })} />
            <button type="button" aria-label={`Remove ${r || "this reason"}`} disabled={v.reasons.length === 1} onClick={() => set({ reasons: v.reasons.filter((_, j) => j !== i) })} className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-ink-soft hover:bg-sel disabled:opacity-30"><Icon name="x" className="h-4 w-4" /></button></div>
        ))}
        <button type="button" disabled={v.reasons.length >= MAX_REASONS} onClick={() => set({ reasons: [...v.reasons, ""] })} className="h-12 w-full text-left text-[15px] font-semibold text-accent disabled:opacity-50">Add a reason</button>
      </Rows>
      {err && <div className="mb-3"><Alert>{err}</Alert></div>}
      <Button type="submit" disabled={busy || JSON.stringify(v) === JSON.stringify(initial)} hotkey="Ctrl+S" data-hotkey="save" className="max-sm:!h-14 max-sm:w-full">{busy ? "Saving…" : "Save"}</Button>
    </form>
  );
}
