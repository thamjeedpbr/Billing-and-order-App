"use client";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { Modal } from "@/components/ui/Modal";
import { Button, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { useTimeZone } from "@/components/phone/CountryContext";
import { debitNoteAction, priceCreditAction } from "@/lib/services/notes";
import type { NoteSheetLine } from "@/lib/services/notes-post";

type Method = { id: number; name: string; kind: string | null; defaultAccountId: number | null };
type Opt = { id: number; name: string };
type Props = { saleId: number; docNo: string; customer: string; lines: NoteSheetLine[]; methods: Method[]; accounts: Opt[]; sym: string; canRefund: boolean; canCredit: boolean; canDebit: boolean };

const CREDIT = [["price_lower", "Price agreed lower"], ["discount", "Discount after sale"], ["damaged_kept", "Damaged, customer kept it"], ["short_delivery", "Less delivered than billed"], ["service_short", "Service not fully given"], ["other", "Other (type it)"]] as const;
const DEBIT = [["price_higher", "Price agreed higher"], ["extra_charge", "Extra charge (delivery, fitting…)"], ["more_delivered", "More delivered than billed"], ["other", "Other (type it)"]] as const;

const D = (v: string) => { try { return new Decimal(v || 0); } catch { return new Decimal(0); } };
/** VAT inside an amount that includes it, at the line's rate (shown only — the server works it out from the bill line). */
const vatIn = (inc: Decimal, rate: number) => (rate > 0 ? inc.mul(rate).div(100 + rate) : new Decimal(0));

/**
 * docs/mockups/zatca-phase-b.html §1–3: "Lower the price" (credit note, no stock) and "Charge more" (debit note) on a
 * signed bill. Both are signed and sent to ZATCA like the bill.
 */
export function BillNotes(p: Props) {
  const [open, setOpen] = useState<"credit" | "debit" | null>(null);
  return (
    <>
      {p.canCredit && <Button variant="secondary" onClick={() => setOpen("credit")}>Lower the price</Button>}
      {p.canDebit && <Button variant="secondary" onClick={() => setOpen("debit")}>Charge more</Button>}
      {open && <NoteModal {...p} kind={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function NoteModal({ kind, onClose, saleId, docNo, customer, lines, methods, accounts, sym, canRefund }: Props & { kind: "credit" | "debit"; onClose: () => void }) {
  const tz = useTimeZone();
  const router = useRouter();
  const [busy, start] = useTransition();
  const credit = kind === "credit";
  const [reason, setReason] = useState<string>(credit ? "price_lower" : "price_higher");
  const [reasonText, setReasonText] = useState("");
  const [mode, setMode] = useState<"lines" | "whole">("lines");
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [names, setNames] = useState<Record<number, string>>({});
  const [whole, setWhole] = useState("");
  const [settle, setSettle] = useState<string>("owe");
  const money = methods.filter((m) => m.kind !== "credit");
  const [methodId, setMethodId] = useState(String(money[0]?.id ?? ""));
  const [accountId, setAccountId] = useState(String(money[0]?.defaultAccountId ?? ""));
  const [error, setError] = useState<string | null>(null);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz || undefined }).format(new Date());

  const totals = useMemo(() => {
    let inc = new Decimal(0), vat = new Decimal(0);
    if (credit && mode === "whole") {
      const amount = D(whole), pool = lines.reduce((a, l) => a.plus(l.left), new Decimal(0));
      if (pool.gt(0)) for (const l of lines) { const part = amount.mul(l.left).div(pool); inc = inc.plus(part); vat = vat.plus(vatIn(part, l.taxRate)); }
    } else for (const l of lines) { const a = D(amounts[l.id] ?? ""); inc = inc.plus(a); vat = vat.plus(vatIn(a, l.taxRate)); }
    return { inc: inc.toDecimalPlaces(2), vat: vat.toDecimalPlaces(2) };
  }, [credit, mode, whole, lines, amounts]);

  const save = () => start(async () => {
    setError(null);
    const base = { saleId, docDate: today, reason, reasonText: reason === "other" ? reasonText : null, paymentMethodId: settle === "refund" || settle === "pay" ? methodId : null, accountId: settle === "refund" || settle === "pay" ? accountId || null : null };
    const r = credit
      ? await priceCreditAction({ ...base, mode, wholeAmount: whole || 0, lines: lines.map((l) => ({ lineId: l.id, amount: amounts[l.id] || 0 })), settle })
      : await debitNoteAction({ ...base, lines: lines.map((l) => ({ lineId: l.id, amount: amounts[l.id] || 0, description: names[l.id] || null })), settle });
    if (!r.ok) { setError(r.error.message); return; }
    toast(`${credit ? "Credit note" : "Debit note"} ${r.data.docNo ?? ""} made`);
    onClose(); router.refresh();
  });

  const reasons = credit ? CREDIT : DEBIT;
  const settles = credit
    ? [["owe", "Lower what they owe"], ...(canRefund ? [["refund", "Give it back now"]] : []), ["credit", "Keep as credit"]]
    : [["owe", "Add to what they owe"], ["pay", "Take payment now"]];
  return (
    <Modal title={`${credit ? "Lower the price" : "Charge more"} · ${docNo}`} onClose={onClose} width="w-[600px]">
      <p className="-mt-1 mb-3 text-[13px] text-ink-soft">{customer}</p>
      <div className="grid gap-3">
        <Field label="Why (goes on the note — ZATCA needs it)" required>
          <Select value={reason} onChange={(e) => setReason(e.target.value)}>{reasons.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
        </Field>
        {reason === "other" && <Field label="Reason" required><Input value={reasonText} onChange={(e) => setReasonText(e.target.value)} maxLength={200} /></Field>}
        {credit && (
          <div className="flex gap-1" role="group" aria-label="How to lower it">
            {([["lines", "By item"], ["whole", "Whole bill"]] as const).map(([k, l]) => <Button key={k} type="button" variant={mode === k ? "primary" : "secondary"} onClick={() => setMode(k)}>{l}</Button>)}
          </div>
        )}
        {credit && mode === "whole" ? (
          <Field label={`Lower by (incl. VAT, ${sym})`} hint="Spread over the items by what is left of each, so each VAT rate gets its part">
            <Input type="number" step="0.01" min="0" inputMode="decimal" value={whole} onChange={(e) => setWhole(e.target.value)} />
          </Field>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead><tr className="text-left text-[12px] text-ink-soft"><th className="py-1 font-medium">Item</th><th className="py-1 text-right font-medium">{credit ? "Left to lower" : "Billed"}</th><th className="py-1 text-right font-medium">{credit ? "Lower by" : "Add"} (incl. VAT)</th></tr></thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.id} className="border-t border-line-soft align-top">
                    <td className="py-1.5 pr-2">{l.name}<div className="text-[11.5px] text-ink-soft">VAT {l.taxRate}%</div>
                      {!credit && D(amounts[l.id] ?? "").gt(0) && <Input className="mt-1" placeholder="Line text (optional)" value={names[l.id] ?? ""} onChange={(e) => setNames({ ...names, [l.id]: e.target.value })} maxLength={120} />}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">{fmt(credit ? l.left : l.total, sym)}</td>
                    <td className="py-1.5 text-right"><Input aria-label={`${credit ? "Lower" : "Add to"} ${l.name}`} className="ml-auto w-28 text-right" type="number" step="0.01" min="0" inputMode="decimal" value={amounts[l.id] ?? ""} onChange={(e) => setAmounts({ ...amounts, [l.id]: e.target.value })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-[13px]">
          <dt className="text-ink-soft">Before VAT</dt><dd className="text-right tabular-nums">{fmt(totals.inc.minus(totals.vat).toFixed(2), sym)}</dd>
          <dt className="text-ink-soft">VAT</dt><dd className="text-right tabular-nums">{fmt(totals.vat.toFixed(2), sym)}</dd>
          <dt className="border-t border-line pt-1 font-semibold">{credit ? "Credit note" : "Debit note"}</dt><dd className="border-t border-line pt-1 text-right font-semibold tabular-nums">{fmt(totals.inc.toFixed(2), sym)}</dd>
        </dl>
        <Field label="The money">
          <div className="flex flex-wrap gap-1" role="group" aria-label="The money">
            {settles.map(([k, l]) => <Button key={k} type="button" variant={settle === k ? "primary" : "secondary"} onClick={() => setSettle(k!)}>{l}</Button>)}
          </div>
        </Field>
        {(settle === "refund" || settle === "pay") && (
          <div className="grid grid-cols-2 gap-2">
            <Field label={settle === "refund" ? "Given back by" : "Paid by"} required><Select value={methodId} onChange={(e) => { setMethodId(e.target.value); setAccountId(String(money.find((m) => String(m.id) === e.target.value)?.defaultAccountId ?? "")); }}>{money.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
            <Field label="Account"><Select value={accountId} onChange={(e) => setAccountId(e.target.value)}><option value="">—</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
          </div>
        )}
        <p className="rounded-md border-l-4 border-brand bg-brand-soft px-3 py-2 text-[12.5px]">
          {credit ? "Makes a credit note against " : "Makes a debit note against "}{docNo}, signed on this device and sent to ZATCA like the bill. Stock does not move.
        </p>
        {error && <p role="alert" className="text-[13px] text-stop">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Back</Button>
          <Button onClick={save} disabled={busy || totals.inc.lte(0)}>{busy ? "Saving…" : `Make ${credit ? "credit" : "debit"} note · ${fmt(totals.inc.toFixed(2), sym)}`}</Button>
        </div>
      </div>
    </Modal>
  );
}
