"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { Box, Pill } from "@/components/admin/ui";
import { UsageBar, periodLabel } from "@/components/einv/EinvUsage";
import { fmtDate } from "@/lib/format";
import type { ChargeSummary } from "@/lib/uae/charges";
import { adminEinvAddBills, adminEinvRecordPayment } from "@/lib/services/uae-einv-admin";

/**
 * Super admin › Business › E-invoicing (UAE) — this period's use, the statement, bills added and payments
 * (docs/37 §12.6, mock-up docs/mockups/uae-einv-charges.html). Quikpair's provider only.
 */
type Payment = { id: number; period: string; bills: number; amount: string; method: string; reference: string | null; note: string | null; paidAt: Date };
type Charges = { now: ChargeSummary | null; statement: ChargeSummary[]; payments: Payment[] };

const Tile = ({ n, l, tone }: { n: string | number; l: string; tone?: "blue" | "red" }) => (
  <div className="rounded-lg border border-[#E6ECF5] bg-[#F4F7FC] px-2.5 py-2">
    <div className={`text-[19px] font-bold ${tone === "blue" ? "text-accent" : tone === "red" ? "text-stop" : ""}`}>{n}</div>
    <div className="text-[12px] text-ink-soft">{l}</div>
  </div>
);
const METHODS = [["bank", "Bank"], ["cash", "Cash"], ["card", "Card"], ["upi", "UPI"], ["other", "Other"]] as const;

export function EinvChargesPanel({ businessId, charges, timeZone }: { businessId: number; charges: Charges; timeZone: string }) {
  const router = useRouter();
  const [open, setOpen] = useState<"bills" | "pay" | null>(null);
  const c = charges.now;
  if (!c) return null;
  const charged = c.allowed !== null;
  return (
    <Box title={<>{periodLabel(c.period)} {c.hold && <Pill tone="soft">Stops at the limit</Pill>}
      {charged && <span className="ml-auto flex gap-1.5"><Button type="button" variant="secondary" onClick={() => setOpen("bills")}>Add bills</Button>
        <Button type="button" variant="secondary" onClick={() => setOpen("pay")}>Record payment</Button></span>}</>} pad>
      {charged ? <>
        <div className="mb-2.5 grid grid-cols-2 gap-2 sm:grid-cols-5">
          <Tile n={c.included} l="Included" />
          <Tile n={c.added ? `+${c.added}` : 0} l="Bills added" />
          <Tile n={c.sent} l="Sent" tone="blue" />
          <Tile n={c.extra} l="Extra bills" tone={c.extra ? "red" : undefined} />
          <Tile n={`AED ${c.due}`} l="Due for extras" tone={Number(c.due) > 0 ? "red" : undefined} />
        </div>
        <UsageBar c={c} />
      </> : <p className="text-[12.5px] text-ink-soft">Not charged — {c.sent} sent in {periodLabel(c.period)}.</p>}

      {charges.statement.length > 0 && charged && (
        <table className="mt-3 w-full text-[12.5px]">
          <thead><tr className="border-b border-line bg-[#F4F7FC] text-left text-ink-soft">
            <th className="p-1.5 font-medium">Period</th><th className="p-1.5 text-right font-medium">Included</th><th className="p-1.5 text-right font-medium">Added</th>
            <th className="p-1.5 text-right font-medium">Sent</th><th className="p-1.5 text-right font-medium">Extra</th><th className="p-1.5 text-right font-medium">Extras (AED)</th>
            <th className="p-1.5 text-right font-medium">Paid for extras</th><th className="p-1.5 font-medium">Status</th></tr></thead>
          <tbody>{charges.statement.map((r) => (
            <tr key={r.period} className="border-b border-[#E6ECF5]">
              <td className="p-1.5">{periodLabel(r.period, false)}</td><td className="p-1.5 text-right">{r.included}</td><td className="p-1.5 text-right">{r.added || "—"}</td>
              <td className="p-1.5 text-right">{r.sent}</td><td className="p-1.5 text-right">{r.extra}</td><td className="p-1.5 text-right">{r.extraCharge}</td>
              <td className="p-1.5 text-right">{Number(r.paidForExtras) ? r.paidForExtras : "—"}</td>
              <td className="p-1.5">{Number(r.due) > 0 ? <Pill tone="redsoft">AED {r.due} due</Pill> : <Pill tone="soft">Nothing due</Pill>}</td>
            </tr>))}</tbody>
        </table>
      )}
      {charged && <p className="mt-1.5 text-[12px] text-ink-soft">Past periods use today&apos;s price and included bills.</p>}

      {charges.payments.length > 0 && (
        <div className="mt-3">
          <h3 className="mb-1 text-[13px] font-semibold">Bills added and payments</h3>
          <ul className="flex flex-col gap-0.5 text-[12.5px]">{charges.payments.map((p) => (
            <li key={p.id}>{fmtDate(p.paidAt, timeZone)} · {p.bills ? <>{p.bills} bills added ({periodLabel(p.period, false)})</> : <>Payment for extras ({periodLabel(p.period, false)})</>} · AED {Number(p.amount).toFixed(2)} · {p.method}{p.reference ? ` · ${p.reference}` : ""}</li>
          ))}</ul>
        </div>
      )}

      {open && <PayModal kind={open} businessId={businessId} c={c} onClose={() => setOpen(null)} onDone={() => { setOpen(null); router.refresh(); }} />}
    </Box>
  );
}

function PayModal({ kind, businessId, c, onClose, onDone }: { kind: "bills" | "pay"; businessId: number; c: ChargeSummary; onClose: () => void; onDone: () => void }) {
  const [bills, setBills] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const suggested = kind === "bills" ? (Number(bills) > 0 && Number(c.price) > 0 ? (Number(bills) * Number(c.price)).toFixed(2) : "") : c.due;
  const save = async (fd: FormData) => {
    setBusy(true); setErr({});
    const base = { businessId, amount: String(fd.get("amount") ?? "").trim() || suggested || "0", method: String(fd.get("method")) as "bank",
      reference: String(fd.get("reference") ?? "") || null, note: String(fd.get("note") ?? "") || null };
    const r = kind === "bills" ? await adminEinvAddBills({ ...base, bills: Number(bills) || 0 }) : await adminEinvRecordPayment({ ...base, period: c.period });
    setBusy(false);
    if (!r.ok) { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    const released = kind === "bills" ? (r.data as { released?: number }).released ?? 0 : 0;
    toast(kind === "bills" ? `Bills added${released ? ` — ${released} waiting bill${released === 1 ? "" : "s"} sent again` : ""}` : "Payment recorded");
    onDone();
  };
  return (
    <Modal title={kind === "bills" ? `Add bills — ${periodLabel(c.period)}` : `Record payment for extras — ${periodLabel(c.period)}`} onClose={onClose} width="w-[460px]">
      <form onSubmit={(e) => { e.preventDefault(); void save(new FormData(e.currentTarget)); }} className="flex flex-col gap-3 p-4">
        <div className="grid grid-cols-2 gap-3">
          {kind === "bills" && <Field label="Bills" required error={err.bills}><Input value={bills} onChange={(e) => setBills(e.target.value.replace(/\D/g, ""))} inputMode="numeric" autoFocus placeholder="200" /></Field>}
          <Field label="Amount paid (AED)" error={err.amount} hint={suggested ? `Suggested: ${suggested}` : undefined}><Input name="amount" inputMode="decimal" placeholder={suggested || "0.00"} /></Field>
          <Field label="Paid by"><Select name="method" defaultValue="bank">{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
          <Field label="Reference"><Input name="reference" /></Field>
          <div className="col-span-2"><Field label="Note"><Input name="note" /></Field></div>
        </div>
        {kind === "bills" && <p className="text-[12.5px] text-ink-soft">The bills count in {periodLabel(c.period)}. Bills that were waiting go out as soon as you save.</p>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button></div>
      </form>
    </Modal>
  );
}
