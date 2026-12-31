"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button, Card } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { CollectPaymentModal, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { walletEditTopUp, walletEditWithdraw, walletTopUp, walletWithdraw } from "@/lib/services/wallet";
import type { WalletEntry } from "@/lib/services/customer-balance";
import { AdvanceVatPicker, type AdvanceVatOption } from "@/components/payments/AdvanceVatPicker";

type Side = "customer" | "supplier";

/**
 * Wallet tab on a customer / supplier: balance, Add funds, Withdraw, and every movement with a running balance.
 * Top-ups and withdrawals are real payments into / out of a payment account (they show on its statement with the note);
 * "Used on …" lines only set earlier money against a bill — no account moves.
 */
export function WalletPanel({ side, contactId, name, balance, locked = 0, entries, methods, accounts, sym, canTopUp, canWithdraw, canEdit = false, lockFor, vat }: {
  /** ZATCA: the VAT picker for a top-up (an advance tax invoice is made) — null when advances get no invoice */
  vat?: AdvanceVatOption[] | null;
  side: Side; contactId: number; name: string; balance: number; entries: WalletEntry[]; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[];
  sym: string; canTopUp: boolean; canWithdraw: boolean; /** payment.update: correct the latest entry */ canEdit?: boolean;
  /** modules/investments.md — the part kept for investments (locked or in deals): it stays in the wallet but can't be withdrawn */
  locked?: number;
  /** the investor's page: Add funds locks the money for investments as it comes in */
  lockFor?: number;
}) {
  const free = Math.max(balance - locked, 0);
  const tz = useTimeZone();
  const [move, setMove] = useState<"top_up" | "withdraw" | null>(null);
  const sup = side === "supplier";
  const KIND: Record<WalletEntry["kind"], { label: string; tone: "green" | "blue" | "amber" | "red" | "neutral" }> = {
    top_up: { label: sup ? "Paid ahead" : "Added", tone: "green" },
    advance: { label: sup ? "Advance paid" : "Advance", tone: "blue" },
    used: { label: "Used", tone: "amber" },
    withdraw: { label: sup ? "Returned to us" : "Withdrawn", tone: "red" },
    refund: { label: "Refund", tone: "red" },
  };
  const rows = [...entries].reverse(); // newest first
  // Only the latest entry can be corrected (later entries build on its balance), and only while none of it is used on a bill.
  const [edit, setEdit] = useState<WalletEntry | null>(null);
  const latest = rows[0];
  const moneyIn = latest?.kind === "top_up" || latest?.kind === "advance";
  const editable = canEdit && !!latest?.paymentId && !latest.locked && (moneyIn ? canTopUp : canWithdraw);
  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="!m-0 !border-0 !bg-transparent !p-0">💳 Wallet</h2>
          <div className={`text-[26px] font-bold tabular-nums ${balance > 0.005 ? "text-accent" : "text-ink-soft"}`}>{fmt(balance, sym)}</div>
          <div className="text-[11.5px] text-ink-soft">{sup ? `money paid to ${name} ahead, not yet used on a purchase` : `money ${name} paid ahead, not yet used on a bill`}</div>
          {locked > 0.005 && <div className="text-[11.5px] text-ink-soft"><span className="font-semibold text-accent-2">{fmt(locked, sym)}</span> kept for investments · {fmt(free, sym)} free</div>}
        </div>
        <div className="flex gap-1.5">
          {canTopUp && <Button type="button" variant="money" onClick={() => setMove("top_up")}>{sup ? "+ Pay ahead" : "+ Add funds"}</Button>}
          {canWithdraw && free > 0.005 && <Button type="button" variant="secondary" onClick={() => setMove("withdraw")}>{sup ? "Take back" : "Withdraw"}</Button>}
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="py-6 text-center text-[12.5px] text-ink-soft">No wallet activity yet.</p>
      ) : (
        <div className="overflow-auto rounded-md border border-line">
          <table className="dt">
            <thead><tr><th>Date</th><th>Type</th><th>Details</th><th className="num">In</th><th className="num">Out</th><th className="num">Balance</th>{editable && <th />}</tr></thead>
            <tbody>
              {rows.map((e, i) => {
                const amt = Number(e.amount); const k = KIND[e.kind];
                const href = e.docId ? (e.docType === "purchase" ? `/purchases/${e.docId}` : `/sales/${e.docId}`) : null;
                return (
                  <tr key={i}>
                    <td className="whitespace-nowrap tabular-nums text-[12px]">{fmtDateTime(e.at, tz)}</td>
                    <td><Badge tone={k.tone}>{k.label}</Badge></td>
                    <td className="text-[12.5px]">
                      {href ? <>On <Link href={href} className="font-mono font-semibold text-brand hover:underline">{e.ref ?? `#${e.docId}`}</Link> <span className="text-ink-soft">— no money moved</span></>
                        : <><span className="font-medium">{[e.method, e.account].filter(Boolean).join(" · ") || "—"}</span>{e.ref && <span className="text-ink-soft"> · ref {e.ref}</span>}
                          {e.note && <div className="text-[11.5px] text-ink-soft">{e.note}</div>}</>}
                    </td>
                    <td className="num font-semibold text-accent">{amt > 0 ? fmt(amt, sym) : ""}</td>
                    <td className="num font-semibold text-red-700">{amt < 0 ? fmt(-amt, sym) : ""}</td>
                    <td className="num font-semibold">{fmt(e.balance, sym)}</td>
                    {editable && <td className="w-px whitespace-nowrap">{i === 0 && <Button type="button" variant="ghost" className="!h-7 !px-2 !text-[12px]" title="Only the latest entry can be changed" onClick={() => setEdit(e)}>Edit</Button>}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-[11.5px] text-ink-soft">
        {sup ? "Paying ahead / taking back" : "Adding / withdrawing"} records a real payment on the payment account you pick (it shows on that account&apos;s statement). &ldquo;Used&rdquo; only sets earlier money against a {sup ? "purchase" : "bill"}.
        {editable && " Only the latest entry can be edited — later entries build on its balance."}
      </p>
      {move && <MoveModal kind={move} side={side} contactId={contactId} name={name} max={move === "withdraw" ? free : balance} locked={locked} lockFor={move === "top_up" ? lockFor : undefined} methods={methods} accounts={accounts} sym={sym} vat={vat} onClose={() => setMove(null)} />}
      {edit && <MoveModal kind={edit.kind === "top_up" || edit.kind === "advance" ? "top_up" : "withdraw"} entry={edit} side={side} contactId={contactId} name={name} max={edit.kind === "top_up" || edit.kind === "advance" ? balance : free} methods={methods} accounts={accounts} sym={sym} onClose={() => setEdit(null)} />}
    </Card>
  );
}

/**
 * Add funds / withdraw on the shared payment sheet: only methods that have an account, split across methods, date, note.
 * With `entry` it corrects that (latest) entry instead: one payment, opened with what was recorded.
 */
/** Just the Add funds / Withdraw buttons (the investor page: money in and out, without the wallet's history). */
export function WalletButtons({ side, contactId, name, balance, locked = 0, methods, accounts, sym, canTopUp, canWithdraw, lockFor }: {
  side: Side; contactId: number; name: string; balance: number; locked?: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string; canTopUp: boolean; canWithdraw: boolean; lockFor?: number;
}) {
  const [move, setMove] = useState<"top_up" | "withdraw" | null>(null);
  const free = Math.max(balance - locked, 0);
  return (<>
    <div className="flex flex-wrap gap-1.5">
      {canTopUp && <Button type="button" variant="money" onClick={() => setMove("top_up")}>+ Add funds</Button>}
      {canWithdraw && free > 0.005 && <Button type="button" variant="secondary" onClick={() => setMove("withdraw")}>Pay out</Button>}
    </div>
    {move && <MoveModal kind={move} side={side} contactId={contactId} name={name} max={move === "withdraw" ? free : balance} locked={locked} lockFor={move === "top_up" ? lockFor : undefined} methods={methods} accounts={accounts} sym={sym} onClose={() => setMove(null)} />}
  </>);
}

function MoveModal({ kind, entry, side, contactId, name, max, locked = 0, lockFor, methods, accounts, sym, vat, onClose }: { kind: "top_up" | "withdraw"; entry?: WalletEntry; side: Side; contactId: number; name: string; max: number; locked?: number; lockFor?: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string; vat?: AdvanceVatOption[] | null; onClose: () => void }) {
  const router = useRouter(); const [pending, start] = useTransition();
  const [taxCategoryId, setTaxCategoryId] = useState<number | null>(vat?.[0]?.id ?? null);
  // a customer's top-up is an advance: ZATCA wants an advance tax invoice in the VAT picked (not for investors' locked money)
  const askVat = !entry && kind === "top_up" && side === "customer" && lockFor == null && !!vat?.length;
  const sup = side === "supplier"; const topUp = kind === "top_up";
  const out = topUp ? sup : !sup; // money leaves our account
  const what = topUp ? (sup ? "Pay ahead" : "Add funds") : (sup ? "Take back" : "Withdraw");
  const labelled = !entry || entry.kind === "top_up" || entry.kind === "withdraw"; // else an advance / refund: plain note
  const title = entry ? `Edit ${{ top_up: "top-up", advance: "advance", withdraw: "withdrawal", refund: "refund", used: "" }[entry.kind]} — ${name}` : topUp ? (sup ? `Pay ${name} ahead` : `Add funds — ${name}`) : (sup ? `Take back from ${name}` : `Withdraw — ${name}`);
  const flow = topUp ? (sup ? "Money goes out of" : "Money comes into") : (sup ? "Money comes back into" : "Money goes out of");
  const label = `Wallet ${topUp ? "top-up" : "withdrawal"} — ${name}`;
  const was = entry ? Math.abs(Number(entry.amount)) : 0;
  const open = topUp || !!entry; // no fixed amount to settle
  return (
    <CollectPaymentModal
      title={title}
      subtitle={entry
        ? `Corrects the entry of ${fmt(was, sym)} — the wallet balance and the account's statement follow.${topUp ? "" : ` Up to ${fmt(max + was, sym)} can be withdrawn.`}`
        : `${flow} the account you pick; it shows on that account's statement as "${label}".${topUp && lockFor != null ? " It is locked for investments as it comes in, so it can't pay their own bills." : ""}${topUp ? "" : (locked > 0.005 ? ` Up to ${fmt(max, sym)} can be withdrawn — ${fmt(locked, sym)} is kept for investments.` : ` Up to ${fmt(max, sym)} is in the wallet.`)}`}
      total={open ? "0.00" : max.toFixed(2)} openAmount={open ? (topUp ? (sup ? "Paying ahead" : "Adding to wallet") : (sup ? "Taking back" : "Withdrawing")) : undefined}
      sym={sym}
      // correcting an entry: how it was paid stays on offer, even when this branch no longer uses it
      methods={entry?.methodId && !methods.some((m) => m.id === entry.methodId) ? [...methods, { id: entry.methodId, name: entry.method ?? "As recorded", kind: "other" }] : methods}
      accounts={entry?.accountId && !accounts.some((a) => a.id === entry.accountId) ? [...accounts, { id: entry.accountId, name: entry.account ?? "As recorded" }] : accounts}
      mode={out ? "pay" : "collect"} dated withNote canCredit={false} allowPartial allowAdvance={open} busy={pending}
      single={!!entry}
      extra={askVat ? <AdvanceVatPicker options={vat!} value={taxCategoryId} onChange={setTaxCategoryId} /> : undefined}
      initial={entry ? { paymentMethodId: entry.methodId ?? 0, accountId: entry.accountId, amount: was.toFixed(2), referenceNo: entry.ref, paidAt: entry.at, note: !labelled ? entry.note : entry.note?.startsWith(`${label} · `) ? entry.note.slice(label.length + 3) : null } : undefined}
      confirmLabel={entry ? "Save changes" : what}
      onClose={onClose}
      onConfirm={(pays, { paidAt, note }) => start(async () => {
        const lines = pays.map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: p.amount, referenceNo: p.referenceNo || null }));
        if (entry) {
          const r = await (topUp ? walletEditTopUp : walletEditWithdraw)({ contactId, side, paymentId: entry.paymentId, paidAt, note, ...lines[0]! });
          if (!r.ok) { toast(r.error.message, "error"); return; }
          toast(`Entry changed to ${fmt(r.data.amount, sym)} — wallet now ${fmt(r.data.balance, sym)}`);
        } else {
          const r = topUp ? await walletTopUp({ contactId, side, paidAt, note, lines, lockFor: lockFor ?? null, taxCategoryId: askVat ? taxCategoryId : null }) : await walletWithdraw({ contactId, side, paidAt, note, lines });
          if (!r.ok) { toast(r.error.message, "error"); return; }
          toast(`${topUp ? "Added" : "Withdrawn"} ${fmt(r.data.total, sym)}${"locked" in r.data && r.data.locked ? " and locked for investments" : ""} — wallet now ${fmt(r.data.balance, sym)}${r.data.advanceDocNo ? ` · advance invoice ${r.data.advanceDocNo}` : ""}${r.data.creditNotes?.length ? ` · credit note ${r.data.creditNotes.join(", ")}` : ""}`);
        }
        router.refresh(); onClose();
      })}
    />
  );
}
