"use client";
import { useMessages } from "@/components/messages/MessageTemplates";
import { AdvanceVatPicker, type AdvanceVatOption } from "@/components/payments/AdvanceVatPicker";
import { Fragment, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { settleContactSplit, settleOptions, ensurePublicToken, refundContactSplit, moneyReturn } from "@/lib/services/ledger";
import { Modal } from "@/components/ui/Modal";
import { CollectPaymentModal, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import type { LedgerRow } from "@/lib/services/ledger";
import { Badge, Button, Field, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmt, fmtPlain } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { useTimeZone, usePublicOrigin } from "@/components/phone/CountryContext";
import { WhatsAppSendModal } from "@/components/phone/WhatsAppSend";

const HREF: Record<string, string> = { sale: "/sales/", sale_return: "/sales/", purchase: "/purchases/", purchase_return: "/purchases/" };
const LABEL: Record<string, string> = { sale: "Invoice", sale_return: "Credit note", purchase: "Bill", purchase_return: "Debit note", payment: "Payment", refund: "Refund", investment: "Investment", journal: "Journal" };

/** Statement grid, newest first. Item wise adds Qty · Rate · Amount columns and a row per item under each bill. */
/** `openingLabel`: the bottom line's words — "Balance before these entries" when older entries are not loaded yet. */
export function LedgerTable({ rows, opening, sym, kind, items = false, openingLabel = "Opening balance" }: { rows: LedgerRow[]; opening: string; sym: string; kind: "customer" | "supplier"; items?: boolean; openingLabel?: string }) {
  const tz = useTimeZone();
  const span = items ? 9 : 6; // columns before Balance
  return (<>
    {/* phones: one line per entry — what and when on the left, the amount and the balance after it on the right */}
    <ul className="divide-y divide-line-soft overflow-hidden rounded-2xl border border-line bg-white sm:hidden">
      {rows.length === 0 && <li className="px-4 py-6 text-center text-[14px] text-ink-soft">No transactions in this period.</li>}
      {[...rows].reverse().map((r, i) => {
        const href = r.docId && (r.kind === "sale" || r.kind === "purchase") ? `${HREF[r.kind]}${r.docId}` : null;
        const body = (<>
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-semibold text-ink">{LABEL[r.kind] ?? r.kind}{r.ref ? <span className="font-normal text-ink-soft"> · {r.ref}</span> : null}</div>
              <div className="mt-0.5 text-[13px] text-ink-soft">{[fmtDate(r.at, tz), r.account ?? r.method, r.note].filter(Boolean).join(" · ")}</div>
            </div>
            <div className="shrink-0 text-right tabular-nums">
              <div className={`text-[15.5px] font-bold ${r.credit ? "text-accent" : "text-ink"}`}>{r.credit ? `− ${fmt(r.credit, sym)}` : r.debit ? `+ ${fmt(r.debit, sym)}` : ""}</div>
              <div className="mt-0.5 text-[12.5px] text-ink-soft">Balance {fmt(r.balance, sym)}</div>
            </div>
          </div>
          {items && !!r.lines?.length && <div className="mt-2 flex flex-col gap-1 rounded-lg bg-zebra px-2.5 py-2 text-[13px]">{r.lines.map((l, j) => <div key={j} className="flex justify-between gap-3"><span className="min-w-0">{l.name} <span className="text-ink-soft">{Number(l.qty)}{l.unit ? ` ${l.unit}` : ""} × {fmt(l.rate, sym)}</span></span><span className="shrink-0 tabular-nums">{fmt(l.amount, sym)}</span></div>)}</div>}
        </>);
        return <li key={i}>{href ? <Link prefetch={false} href={href} className="block px-3.5 py-3 active:bg-zebra">{body}</Link> : <div className="px-3.5 py-3">{body}</div>}</li>;
      })}
      <li className="flex justify-between gap-3 bg-zebra px-3.5 py-2.5 text-[14px]"><span className="text-ink-soft">{openingLabel}</span><span className="font-semibold tabular-nums">{fmt(opening, sym)}</span></li>
    </ul>
    <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)] max-sm:hidden">
      <table className="dt">
        <thead><tr><th>Date</th><th>Type</th><th>Reference</th><th>{items ? "Item / details" : "Details"}</th>
          {items && <><th className="num">Qty</th><th className="num">Rate</th><th className="num">Amount</th></>}
          <th className="num">{kind === "customer" ? "Billed" : "Bill"}</th><th className="num">{kind === "customer" ? "Received" : "Paid"}</th><th className="num">Balance</th></tr></thead>
        <tbody>
          {/* newest first; each balance is the balance right after that entry, so the latest one is the closing balance */}
          {rows.length > 0 && <tr><td colSpan={span} className="font-semibold">Closing balance</td><td className={`num font-semibold ${Number(rows.at(-1)!.balance) > 0 ? "text-accent-2" : ""}`}>{fmt(rows.at(-1)!.balance, sym)}</td></tr>}
          {[...rows].reverse().map((r, i) => (
            <Fragment key={i}>
              <tr className={items && r.lines?.length ? "font-medium" : undefined}>
                <td className="tabular-nums">{fmtDate(r.at, tz)}</td>
                <td><Badge tone={r.kind === "payment" ? "green" : r.kind.endsWith("_return") || r.kind === "refund" ? "amber" : "neutral"}>{LABEL[r.kind] ?? r.kind}</Badge></td>
                <td>{r.docId && HREF[r.kind] && (r.kind === "sale" || r.kind === "purchase") ? <Link prefetch={false} href={`${HREF[r.kind]}${r.docId}`} className="font-mono text-brand hover:underline">{r.ref}</Link> : <span className="font-mono">{r.ref ?? "—"}</span>}</td>
                <td className="max-w-[280px] font-normal text-ink-soft">{[r.account ?? r.method, r.note].filter(Boolean).join(" · ")}</td>
                {items && <td colSpan={3} />}
                <td className="num">{r.debit && fmt(r.debit, sym)}</td><td className="num text-accent">{r.credit && fmt(r.credit, sym)}</td>
                <td className={`num font-semibold ${Number(r.balance) > 0 ? "text-accent-2" : ""}`}>{fmt(r.balance, sym)}</td>
              </tr>
              {items && (r.lines ?? []).map((l, j) => (
                <tr key={j} className="text-[12.5px]">
                  <td colSpan={3} className="!py-1" />
                  <td className="!py-1">{l.name}</td>
                  <td className="num !py-1 whitespace-nowrap">{Number(l.qty)}{l.unit ? <span className="text-ink-soft"> {l.unit}</span> : null}</td>
                  <td className="num !py-1">{fmt(l.rate, sym)}</td>
                  <td className="num !py-1">{fmt(l.amount, sym)}</td>
                  <td colSpan={3} className="!py-1" />
                </tr>))}
            </Fragment>))}
          {rows.length === 0 && <tr><td colSpan={span + 1} className="py-6 text-center text-ink-soft">No transactions in this period.</td></tr>}
          <tr><td colSpan={span} className="font-medium text-ink-soft">{openingLabel}</td><td className="num font-semibold">{fmt(opening, sym)}</td></tr>
        </tbody>
      </table>
    </div>
  </>);
}

/** "Showing 100 of 2,440 entries · Load 100 older": under a statement that loads a page at a time. */
export function MoreBar({ shown, total, busy, onMore, older, size = 100 }: { shown: number; total: number; busy: boolean; onMore: () => void; older?: boolean; size?: number }) {
  if (shown >= total) return null;
  return (
    <div className="mt-1.5 flex items-center justify-center gap-3 text-[12.5px] text-ink-soft print:hidden">
      <span>Showing {shown.toLocaleString("en-IN")} of {total.toLocaleString("en-IN")} entries{older ? ", latest first" : ""}</span>
      <Button type="button" variant="secondary" disabled={busy} onClick={onMore}>{busy ? "Loading…" : `Load ${Math.min(size, total - shown)} ${older ? "older" : "more"}`}</Button>
    </div>
  );
}

/**
 * The contact page's statement, a page at a time: the latest entries first, older ones on "Load older"
 * (list-actions contactStatementPage). While older entries are not loaded, the bottom line is the balance before
 * the oldest one shown, not the period's opening. Give it a `key` of the period / view so a new one starts over.
 */
export function PagedLedger({ initial, total, opening, sym, kind, items, load }: {
  initial: LedgerRow[]; total: number; opening: string; sym: string; kind: "customer" | "supplier"; items: boolean;
  load: (page: number) => Promise<{ rows: LedgerRow[]; total: number }>;
}) {
  const [rows, setRows] = useState(initial); const [page, setPage] = useState(1); const [count, setCount] = useState(total); const [busy, setBusy] = useState(false);
  const more = async () => {
    setBusy(true);
    try {
      const r = await load(page + 1);
      if (!r.rows.length) { setCount(rows.length); return; } // an empty page = the end, even if the count moved
      setRows((cur) => [...r.rows, ...cur]); setPage((p) => p + 1); setCount(r.total);
    } catch { toast("Could not load older entries", "error"); } finally { setBusy(false); }
  };
  const first = rows[0]; const partial = !!first && rows.length < count;
  const before = partial ? (Number(first.balance) - Number(first.debit || 0) + Number(first.credit || 0)).toFixed(2) : opening;
  return (<>
    <LedgerTable rows={rows} opening={before} openingLabel={partial ? "Balance before these entries" : undefined} sym={sym} kind={kind} items={items} />
    <MoreBar shown={rows.length} total={count} busy={busy} onMore={() => void more()} older />
  </>);
}

export function SettleForm({ contactId, name, kind, due, methods, accounts, sym }: { contactId: number; name: string; kind: "customer" | "supplier"; due: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string }) {
  const [open, setOpen] = useState(false); const router = useRouter();
  return (<>
    <Button variant="money" onClick={() => setOpen(true)} hotkey="F8" data-settle-open>{kind === "customer" ? "Receive payment" : "Pay supplier"}</Button>
    {open && <ContactPaySheet contactId={contactId} name={name} kind={kind} due={due} methods={methods} accounts={accounts} sym={sym} onClose={() => setOpen(false)} onDone={() => { setOpen(false); router.refresh(); }} />}
  </>);
}

/**
 * Receive from a customer / pay a supplier with the payment sheet (cash / UPI / card, split, part payment, date).
 * Allocated on the server: the opening balance and the oldest open invoices / bills, in the order the switch picks
 * (default from Settings → Business → Payments); anything beyond both stays as an advance.
 */
export function ContactPaySheet({ contactId, name, kind, due, methods, accounts, sym, onClose, onDone }: { contactId: number; name: string; kind: "customer" | "supplier"; due: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string; onClose: () => void; onDone: () => void }) {
  const [pending, start] = useTransition(); const customer = kind === "customer";
  const owed = Math.max(due, 0);
  const direction = customer ? "in" : "out";
  const docs = customer ? "invoices" : "bills";
  // opening balance still owed + the business default (Settings → Business → Payments); the switch overrides it per payment
  const [openingDue, setOpeningDue] = useState(0);
  const [applyTo, setApplyTo] = useState<"opening" | "invoices" | null>(null);
  // Wallet money that can go on open bills now. The balance (`due`) already counts it as paid, so the sheet adds it back
  // as the bill and the "Pay from wallet" line takes it off again: the bills get settled, not just the net balance.
  const [walletUsable, setWalletUsable] = useState(0);
  // ZATCA: the VAT of whatever is kept as an advance (null = no advance invoices here)
  const [advanceVat, setAdvanceVat] = useState<AdvanceVatOption[] | null>(null);
  const [taxCategoryId, setTaxCategoryId] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void settleOptions({ contactId, direction }).then((r) => {
      if (!live || !r.ok) return;
      setOpeningDue(Number(r.data.openingDue)); setWalletUsable(Number(r.data.wallet));
      setAdvanceVat(r.data.advanceVat); setTaxCategoryId(r.data.advanceVat?.[0]?.id ?? null);
      setApplyTo((cur) => cur ?? (r.data.openingFirst ? "opening" : "invoices"));
    });
    return () => { live = false; };
  }, [contactId, direction]);
  const hasOpening = openingDue > 0.005;
  const hasWallet = walletUsable > 0.005;
  const subtitle = owed <= 0 && hasWallet ? `The wallet covers the open ${docs} — no new money is needed; anything added is kept as an advance`
    : owed <= 0 ? "Nothing due — this will be kept as an advance"
    : hasOpening && applyTo === "opening" ? `Clears the opening balance (${fmt(openingDue, sym)}) first, then the oldest open ${docs}`
    : hasOpening ? `Settles the oldest open ${docs} first, then the opening balance (${fmt(openingDue, sym)})`
    : `Settles the oldest open ${docs} first`;
  return (
    <CollectPaymentModal
      title={`${customer ? "Collect payment" : "Pay supplier"} — ${name}`}
      subtitle={subtitle}
      extra={<>{hasOpening && applyTo && owed > 0 ? (
        <div className="mb-3">
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Apply this payment to</div>
          <div role="radiogroup" className="grid grid-cols-2 gap-1 rounded-lg border border-slate-200 bg-slate-100/90 p-0.5 text-[12.5px] font-semibold">
            <button type="button" role="radio" aria-checked={applyTo === "opening"} onClick={() => setApplyTo("opening")} className={`rounded-md py-1.5 ${applyTo === "opening" ? "bg-white text-brand-2 shadow-sm" : "text-ink-soft"}`}>Opening balance first</button>
            <button type="button" role="radio" aria-checked={applyTo === "invoices"} onClick={() => setApplyTo("invoices")} className={`rounded-md py-1.5 ${applyTo === "invoices" ? "bg-white text-brand-2 shadow-sm" : "text-ink-soft"}`}>{customer ? "Invoices first" : "Bills first"}</button>
          </div>
        </div>
      ) : null}
      {advanceVat?.length ? <AdvanceVatPicker options={advanceVat} value={taxCategoryId} onChange={setTaxCategoryId} /> : null}</>}
      total={(owed + walletUsable).toFixed(2)} sym={sym} methods={methods} accounts={accounts}
      customer={{ id: contactId, name, due: String(due) }}
      wallet={hasWallet ? kind : false} walletCap={walletUsable}
      mode={customer ? "collect" : "pay"} dated withNote canCredit={false} allowPartial allowAdvance busy={pending}
      confirmLabel={customer ? "Record payment" : "Pay supplier"}
      onClose={onClose}
      onConfirm={(pays, { paidAt, note, wallet }) => start(async () => {
        const r = await settleContactSplit({ contactId, direction, paidAt, note, applyTo, wallet, taxCategoryId: advanceVat?.length ? taxCategoryId : null,
          lines: pays.map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: p.amount, referenceNo: p.referenceNo || null })) });
        if (!r.ok) { toast(r.error.message, "error"); return; }
        const fromWallet = Number(r.data.wallet) > 0.005;
        const parts = [fromWallet && Number(r.data.total) > 0.005 && `${fmt(r.data.wallet, sym)} from the wallet`, Number(r.data.opening) > 0.005 && `${fmt(r.data.opening, sym)} to opening balance`, Number(r.data.unallocated) > 0.005 && `${fmt(r.data.unallocated, sym)} kept as advance`].filter(Boolean);
        const head = Number(r.data.total) > 0.005 ? `${customer ? `Received ${fmt(r.data.total, sym)} from` : `Paid ${fmt(r.data.total, sym)} to`} ${name}` : `${fmt(r.data.wallet, sym)} of ${name}'s wallet set against open ${docs}`;
        toast(`${r.data.voucherNo ? `${r.data.voucherNo}: ` : ""}${head}${parts.length ? ` (${parts.join(", ")})` : ""}${r.data.advanceDocNo ? ` · advance invoice ${r.data.advanceDocNo}` : ""}`);
        onDone();
      })}
    />
  );
}

export function ShareStatement({ contactId, name, mobile, alternate, token, due, sym, businessName }: { contactId: number; name: string; mobile: string | null; alternate?: string | null; token: string | null; due: string; sym: string; businessName: string }) {
  const [pending, start] = useTransition(); // a token saved before links carried their business (`<id>-…`): ask the server, which hands back the full one
  const [t, setT] = useState(token && /^\d+-/.test(token) ? token : null); const router = useRouter();
  const [send, setSend] = useState<string | null>(null); // the link, while the WhatsApp dialog is open
  const origin = usePublicOrigin(), { fill } = useMessages();
  const url = t ? `${origin}/s/${t}` : null;
  const get = (rotate = false) => new Promise<string>((res) => start(async () => { const r = await ensurePublicToken({ contactId, rotate }); if (r.ok) { setT(r.data.token); res(`${origin}/s/${r.data.token}`); router.refresh(); } else { toast(r.error.message, "error"); res(""); } }));
  const text = (u: string) => fill("contact.statement", { customer: name, shop: businessName, dueLine: Number(due) > 0 ? ` — balance due ${sym}${Number(due).toFixed(2)}` : "", link: u });
  return (
    <div className="flex flex-wrap gap-1.5">
      <Button variant="secondary" disabled={pending} onClick={async () => { const u = url ?? (await get()); if (u) { await navigator.clipboard.writeText(u); toast("Statement link copied"); } }}>Copy statement link</Button>
      <Button variant="secondary" disabled={pending} onClick={async () => { const u = url ?? (await get()); if (u) setSend(u); }}>WhatsApp</Button>
      {t && <Button variant="ghost" disabled={pending} onClick={() => void get(true)} title="Old links stop working">Rotate link</Button>}
      {send && <WhatsAppSendModal title={`Share statement — ${name}`} to={[{ label: "Mobile", value: mobile }, { label: "Alternate", value: alternate }]} message={text(send)} onClose={() => setSend(null)} />}
    </div>
  );
}

const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };

/**
 * Money moving back the other way, for any contact: hand back an advance / credit (Refund), or record a return in money
 * only — no items — as a credit note (customer) or debit note (supplier), optionally paid out at once.
 */
export function MoneyBackActions({ contactId, name, side, held, methods, accounts, sym }: { contactId: number; name: string; side: "customer" | "supplier"; held: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string }) {
  const [open, setOpen] = useState<"refund" | "return" | null>(null);
  const router = useRouter();
  const done = () => { setOpen(null); router.refresh(); };
  return (<>
    <Button variant="secondary" onClick={() => setOpen("refund")} title={held > 0.005 ? `${fmtPlain(held, sym)} held for them` : "Nothing held for them yet"}>
      {side === "customer" ? "Refund / pay back" : "Refund from supplier"}
    </Button>
    <Button variant="secondary" onClick={() => setOpen("return")}>{side === "customer" ? "Credit note (money)" : "Debit note (money)"}</Button>
    {open === "refund" && <RefundModal contactId={contactId} name={name} side={side} held={held} methods={methods} accounts={accounts} sym={sym} onClose={() => setOpen(null)} onDone={done} />}
    {open === "return" && <MoneyReturnModal contactId={contactId} name={name} side={side} methods={methods} accounts={accounts} sym={sym} onClose={() => setOpen(null)} onDone={done} />}
  </>);
}

/** Refund on the shared payment sheet: only methods that have an account, split across methods, date, description. */
function RefundModal({ contactId, name, side, held, methods, accounts, sym, onClose, onDone }: { contactId: number; name: string; side: "customer" | "supplier"; held: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string; onClose: () => void; onDone: () => void }) {
  const [pending, start] = useTransition();
  const customer = side === "customer";
  if (held <= 0.005) return (
    <Modal title={`${customer ? "Refund to" : "Refund from"} ${name}`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <p className="rounded-md border border-line bg-zebra px-3 py-2 text-[12.5px] text-ink-soft">Nothing is held for {name}. If you owe them money without items coming back, record a <b>{customer ? "credit" : "debit"} note (money)</b> first — it can be paid out at the same time.</p>
        <div className="flex justify-end border-t border-line-soft pt-3"><Button variant="secondary" onClick={onClose}>Close</Button></div>
      </div>
    </Modal>
  );
  return (
    <CollectPaymentModal
      title={`${customer ? "Refund to" : "Refund from"} ${name}`}
      subtitle={`Held for them: ${fmt(held, sym)} — advances and ${customer ? "credit" : "debit"} notes not yet used. ${customer ? "The money goes out of your drawer / account." : "The supplier pays this back to you."}`}
      total={held.toFixed(2)} sym={sym} methods={methods} accounts={accounts}
      mode={customer ? "pay" : "collect"} dated withNote canCredit={false} allowPartial busy={pending}
      confirmLabel={customer ? "Refund" : "Record refund"}
      onClose={onClose}
      onConfirm={(pays, { paidAt, note }) => start(async () => {
        const r = await refundContactSplit({ contactId, side, paidAt, note, lines: pays.map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: p.amount, referenceNo: p.referenceNo || null })) });
        if (!r.ok) { toast(r.error.message, "error"); return; }
        toast(`${customer ? "Refunded" : "Received back"} ${fmt(r.data.amount, sym)} ${customer ? "to" : "from"} ${name}`);
        onDone();
      })}
    />
  );
}

function MoneyReturnModal({ contactId, name, side, methods, accounts, sym, onClose, onDone }: { contactId: number; name: string; side: "customer" | "supplier"; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string; onClose: () => void; onDone: () => void }) {
  const [pending, start] = useTransition();
  const [amount, setAmount] = useState(""); const [docDate, setDocDate] = useState(today()); const [note, setNote] = useState("");
  const [payNow, setPayNow] = useState(false); const [paySheet, setPaySheet] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const customer = side === "customer";
  const amt = Number(amount) || 0;
  const save = (lines: { paymentMethodId: number; accountId: number | null; amount: string; referenceNo: string | null }[] | null) => start(async () => {
    setErr(null);
    const r = await moneyReturn({ contactId, side, amount: amt, docDate, note: note.trim(), payNow: lines });
    if (!r.ok) { if (lines) toast(r.error.message, "error"); else setErr(r.error.message); return; }
    toast(`${customer ? "Credit" : "Debit"} note ${r.data.docNo} for ${fmt(amt, sym)}${Number(r.data.refunded) > 0 ? ` — ${fmt(r.data.refunded, sym)} ${customer ? "paid out" : "received"}` : ""}`);
    onDone();
  });
  // step 2 of "pay it out now": the shared payment sheet; Back returns to the note with everything typed kept
  if (paySheet) return (
    <CollectPaymentModal
      title={`${customer ? "Pay out credit note" : "Receive for debit note"} — ${name}`}
      subtitle={`${customer ? "Credit" : "Debit"} note for ${fmt(amt, sym)} — ${note.trim()}. ${customer ? "Anything not paid out now stays as their credit." : "Anything not received now stays in the balance."}`}
      total={amt.toFixed(2)} sym={sym} methods={methods} accounts={accounts}
      mode={customer ? "pay" : "collect"} canCredit={false} allowPartial busy={pending}
      confirmLabel={customer ? "Save & pay out" : "Save & receive"}
      onClose={() => setPaySheet(false)}
      onConfirm={(pays) => save(pays.map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: p.amount, referenceNo: p.referenceNo || null })))}
    />
  );
  return (
    <Modal title={`${customer ? "Credit note" : "Debit note"} (money only) — ${name}`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <p className="rounded-md border border-line bg-zebra px-3 py-2 text-[12.5px] text-ink-soft">
          {customer
            ? <>Give the customer money back <b>without items coming back</b> — a rate difference, short weight, damaged goods not taken back, goodwill. It lowers what they owe; if they owe nothing it becomes their credit.</>
            : <>The supplier owes you money <b>without items going back</b> — a rate difference, short or damaged supply. It lowers what you owe them; if you owe nothing they owe you.</>}
          {" "}No stock moves.
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Amount" required><Input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" className="text-right text-[15px] font-semibold tabular-nums" autoFocus /></Field>
          <Field label="Date" required><Input type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} /></Field>
        </div>
        <Field label="Reason / description" required><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder={customer ? "e.g. 2 kg short on INV-0012, rate corrected" : "e.g. 3 kg short in yesterday's supply"} /></Field>
        <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-200 bg-slate-100/90 p-0.5 text-[12.5px] font-semibold">
          <button type="button" onClick={() => setPayNow(false)} className={`rounded-md py-1.5 ${!payNow ? "bg-white text-brand-2 shadow-sm" : "text-ink-soft"}`}>{customer ? "Keep as their credit" : "Adjust in balance"}</button>
          <button type="button" onClick={() => setPayNow(true)} className={`rounded-md py-1.5 ${payNow ? "bg-white text-brand-2 shadow-sm" : "text-ink-soft"}`}>{customer ? "Pay it out now" : "Supplier pays now"}</button>
        </div>
        {err && <p className="text-[12px] font-semibold text-red-700">{err}</p>}
        <div className="flex justify-end gap-2 border-t border-line-soft pt-3">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={pending || amt <= 0 || !note.trim()} onClick={() => (payNow ? setPaySheet(true) : save(null))}>
            {pending ? "Saving…" : payNow ? `Next — ${customer ? "pay out" : "receive"}${amt > 0 ? ` ${fmt(amt, sym)}` : ""}` : `Save ${customer ? "credit" : "debit"} note${amt > 0 ? ` · ${fmt(amt, sym)}` : ""}`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
