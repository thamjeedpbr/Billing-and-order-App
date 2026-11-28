"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { openRegister, closeRegister } from "@/lib/services/register";
import type { currentRegister } from "@/lib/services/register";
import { Badge, Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";

type Reg = NonNullable<Awaited<ReturnType<typeof currentRegister>>>;
const NOTES = [500, 200, 100, 50, 20, 10, 5, 2, 1];

export function OpenRegisterCard({ locations, defaultLocationId, sym }: { locations: Array<{ id: number; name: string }>; defaultLocationId: number | null; sym: string }) {
  const [pending, start] = useTransition(); const router = useRouter();
  return (
    <form className="flex max-w-md flex-col gap-3 rounded-[10px] border border-line bg-white p-4 shadow-[var(--shadow)]" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); start(async () => { const r = await openRegister({ locationId: fd.get("locationId"), openingAmount: fd.get("openingAmount") }); if (r.ok) { toast("Register opened"); router.refresh(); } else toast(r.error.message, "error"); }); }}>
      <h2 className="text-[15px] font-semibold">Open cash register</h2>
      <Field label="Counter / location" required><Select name="locationId" defaultValue={defaultLocationId ?? ""} required>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
      <Field label={`Opening cash in drawer (${sym})`} required><Input name="openingAmount" inputMode="decimal" defaultValue="0" className="text-right text-[16px] font-semibold tabular-nums" autoFocus onFocus={(e) => e.target.select()} /></Field>
      <Button type="submit" variant="money" disabled={pending} className="!h-11 !text-[15px]">{pending ? "Opening…" : "Open register"}</Button>
    </form>
  );
}

export function RegisterSummary({ reg, sym, onClosed, canClose = true }: { reg: Reg; sym: string; onClosed?: () => void; canClose?: boolean }) {
  const tz = useTimeZone();
  const [closing, setClosing] = useState(false);
  const expected = Number(reg.openingAmount) + Number(reg.totals.cashNet);
  return (
    <div className="rounded-[10px] border border-line bg-white shadow-[var(--shadow)]">
      <div className="flex items-center justify-between border-b border-line-soft px-4 py-2"><div><span className="text-[13px] font-semibold">Register #{reg.id}</span> <Badge tone="green">open</Badge><div className="text-[11.5px] text-ink-soft">since {fmtDateTime(reg.openedAt, tz)}</div></div>{canClose && <Button variant="secondary" className="!text-stop" onClick={() => setClosing(true)}>Close register</Button>}</div>
      <div className="grid grid-cols-2 gap-3 p-4 text-[13px] lg:grid-cols-4">
        <div><div className="text-[11px] uppercase tracking-wider text-ink-soft">Opening cash</div><div className="text-[18px] font-semibold tabular-nums">{fmt(reg.openingAmount, sym)}</div></div>
        <div><div className="text-[11px] uppercase tracking-wider text-ink-soft">Sales</div><div className="text-[18px] font-semibold tabular-nums">{fmt(reg.totals.salesTotal, sym)}</div><div className="text-[11px] text-ink-soft">{reg.totals.sales} bills</div></div>
        <div><div className="text-[11px] uppercase tracking-wider text-ink-soft">Cash in − out</div><div className="text-[18px] font-semibold tabular-nums">{fmt(reg.totals.cashNet, sym)}</div></div>
        <div><div className="text-[11px] uppercase tracking-wider text-ink-soft">Expected in drawer</div><div className="text-[18px] font-semibold tabular-nums text-accent">{fmt(expected, sym)}</div></div>
      </div>
      <table className="dt"><thead><tr><th>Method</th><th className="num">Received</th><th className="num">Refunded</th><th className="num">Bills</th></tr></thead><tbody>
        {reg.totals.byMethod.map((m) => <tr key={m.method}><td>{m.method}{m.is_cash && <span className="text-ink-soft"> · drawer</span>}</td><td className="num">{fmt(m.received, sym)}</td><td className="num text-stop">{Number(m.refunded) ? fmt(m.refunded, sym) : "—"}</td><td className="num">{Number(m.count)}</td></tr>)}
        {reg.totals.byMethod.length === 0 && <tr><td colSpan={4} className="py-4 text-center text-ink-soft">No payments yet on this register.</td></tr>}
      </tbody></table>
      {closing && <CloseSheet reg={reg} expected={expected} sym={sym} onClose={() => setClosing(false)} onClosed={onClosed} />}
    </div>
  );
}

function CloseSheet({ reg, expected, sym, onClose, onClosed }: { reg: Reg; expected: number; sym: string; onClose: () => void; onClosed?: () => void }) {
  const [den, setDen] = useState<Record<string, string>>({}); const [manual, setManual] = useState(""); const [note, setNote] = useState("");
  const [pending, start] = useTransition(); const router = useRouter();
  const counted = manual !== "" ? Number(manual) : NOTES.reduce((a, n) => a + n * Number(den[n] || 0), 0);
  const variance = counted - expected;
  return (
    <Modal title="Close register — count the drawer" onClose={onClose} width="w-[560px]">
      <div className="grid grid-cols-3 gap-2">
        {NOTES.map((n) => <label key={n} className="flex items-center gap-2 rounded-md border border-line px-2 py-1 text-[12.5px]"><span className="w-10 font-semibold tabular-nums">{sym}{n}</span><span className="text-ink-soft">×</span><Input value={den[n] ?? ""} onChange={(e) => { setManual(""); setDen((d) => ({ ...d, [n]: e.target.value })); }} inputMode="numeric" className="!h-7 text-right tabular-nums" placeholder="0" /></label>)}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <Field label="…or type the counted total"><Input value={manual} onChange={(e) => setManual(e.target.value)} inputMode="decimal" className="text-right font-semibold tabular-nums" placeholder={counted ? counted.toFixed(2) : ""} /></Field>
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. ₹50 given as change from pocket" /></Field>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-md bg-zebra p-2"><div className="text-[11px] uppercase tracking-wider text-ink-soft">Expected</div><div className="text-[18px] font-semibold tabular-nums">{fmt(expected, sym)}</div></div>
        <div className="rounded-md bg-zebra p-2"><div className="text-[11px] uppercase tracking-wider text-ink-soft">Counted</div><div className="text-[18px] font-semibold tabular-nums">{fmt(counted, sym)}</div></div>
        <div className={`rounded-md p-2 ${Math.abs(variance) < 0.5 ? "bg-brand-soft" : "bg-stop-soft"}`}><div className="text-[11px] uppercase tracking-wider text-ink-soft">Variance</div><div className={`text-[18px] font-semibold tabular-nums ${Math.abs(variance) < 0.5 ? "text-accent" : "text-stop"}`}>{variance >= 0 ? "+" : "−"}{fmt(Math.abs(variance), sym)}</div></div>
      </div>
      <div className="mt-4 flex justify-end gap-1.5"><Button variant="secondary" onClick={onClose}>Back</Button><Button variant="primary" disabled={pending} onClick={() => start(async () => { const r = await closeRegister({ id: reg.id, closingAmount: counted, note: note || null, denominations: manual !== "" ? null : Object.fromEntries(Object.entries(den).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)])) }); if (r.ok) { toast(`Register closed · variance ${sym}${r.data.variance}`); onClose(); onClosed?.(); router.refresh(); } else toast(r.error.message, "error"); })}>{pending ? "Closing…" : "Close register"}</Button></div>
    </Modal>
  );
}
