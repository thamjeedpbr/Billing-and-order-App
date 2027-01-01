"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { Button, Checkbox, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { fmt, fmtPlain } from "@/components/documents/money";
import { useTimeZone } from "@/components/phone/CountryContext";
import { localDay } from "@/lib/dates";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/lib/payments/account-fit";
import { investCandidatesAction, payPurchaseWithInvestors, settleInvestment, undoInvestment } from "@/lib/services/investor-actions";
import type { InvestCandidate } from "@/lib/services/investment-deals";

type Row = { investorId: number; amount: string; sharePct: string };
type Errors = Record<string, string[]> | undefined;

/**
 * modules/investments.md Phase 2 — "Pay with investors": pick investors and how much of their money goes into this
 * purchase (locked money first, then free), their profit % for this deal, and how the supplier is paid. The rest can be
 * paid now from the business's own money, or left owing.
 */
export function PayWithInvestorsButton(p: { purchaseId: number; docNo: string | null; total: number; due: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string }) {
  const [open, setOpen] = useState(false);
  if (p.due <= 0.005) return null;
  return (<>
    <Button type="button" variant="secondary" onClick={() => setOpen(true)}>Pay with investors</Button>
    {open && <PayWithInvestorsModal {...p} onClose={() => setOpen(false)} />}
  </>);
}

export function MoneyFrom({ label, methods, accounts, methodId, accountId, onChange }: { label: string; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; methodId: number | null; accountId: number | null; onChange: (m: number | null, a: number | null) => void }) {
  const m = methods.find((x) => x.id === methodId);
  const fit = m ? getAccountsForMethod(m, accounts) : [];
  return (
    <div className="grid grid-cols-2 gap-2">
      <Field label={label}>
        <Select value={methodId ?? ""} onChange={(e) => {
          const id = e.target.value ? Number(e.target.value) : null; const mm = methods.find((x) => x.id === id);
          const acc = mm ? (mm.defaultAccountId ?? getAccountsForMethod(mm, accounts)[0]?.id ?? null) : null;
          onChange(id, acc);
        }}>
          <option value="">Pick…</option>
          {methods.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </Select>
      </Field>
      <Field label="Account">
        <Select value={accountId ?? ""} onChange={(e) => onChange(methodId, e.target.value ? Number(e.target.value) : null)} disabled={!m}>
          <option value="">{fit.length ? "Pick…" : "—"}</option>
          {(fit.length ? fit : accounts).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </Select>
      </Field>
    </div>
  );
}

/** The investors who can put money in now (locked + free, less what is already in deals); null while loading. */
export function useInvestCandidates() {
  const [cands, setCands] = useState<InvestCandidate[] | null>(null);
  useEffect(() => { investCandidatesAction().then(setCands).catch(() => setCands([])); }, []);
  return cands;
}

export type StakeRow = Row;
export const stakesTotal = (rows: Row[]) => rows.reduce((a, r) => a.plus(Number(r.amount) || 0), new Decimal(0));

/**
 * Where the investors' part is paid from: the account their money came into (the server picks the same — the one
 * holding most of what they put in). null when none of the picked investors' money came in through an account: then
 * the account is picked by hand.
 */
export function heldInFor(rows: Row[], cands: InvestCandidate[] | null): InvestCandidate["heldIn"] {
  const w = new Map<string, { h: NonNullable<InvestCandidate["heldIn"]>; amount: number }>();
  for (const r of rows) {
    const h = cands?.find((c) => c.id === r.investorId)?.heldIn; if (!h) continue;
    const k = `${h.methodId}:${h.accountId}`;
    w.set(k, { h, amount: (w.get(k)?.amount ?? 0) + (Number(r.amount) || 0) });
  }
  return [...w.values()].sort((a, b) => b.amount - a.amount)[0]?.h ?? null;
}
/** The investors' part is ready to pay: someone picked, and an account known (theirs, or picked by hand). */
export const stakesReady = (rows: Row[], cands: InvestCandidate[] | null, inv: { m: number | null }) => rows.length > 0 && (!!heldInFor(rows, cands) || !!inv.m);

/**
 * Who puts money in and how much (locked money first, then free) and their profit % for this deal. It is paid from the
 * account their money came into — picked by hand only when that is not known. Used by Pay with investors on a saved purchase and by the payment step of Buy stock.
 */
export function InvestorStakes({ cands, rows, setRows, inv, setInv, due, purchaseTotal, methods, accounts, sym, err }: {
  cands: InvestCandidate[] | null; rows: Row[]; setRows: (r: Row[]) => void; inv: { m: number | null; a: number | null }; setInv: (v: { m: number | null; a: number | null }) => void;
  /** what is still owed to the supplier — the investors can pay up to this */ due: number; purchaseTotal: number;
  methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string; err?: Errors;
}) {
  const byId = (id: number) => cands?.find((c) => c.id === id);
  const left = Decimal.max(new Decimal(due).minus(stakesTotal(rows)), 0);
  const add = (id: number) => {
    const c = byId(id); if (!c) return;
    const want = Decimal.min(new Decimal(c.available), left);
    setRows([...rows, { investorId: id, amount: want.gt(0) ? want.toFixed(2) : "", sharePct: c.defaultSharePct }]);
  };
  const set = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const unused = (cands ?? []).filter((c) => !rows.some((r) => r.investorId === c.id));
  const held = heldInFor(rows, cands);
  if (cands == null) return <p className="text-[12.5px] text-ink-soft">Loading investors…</p>;
  if (cands.length === 0) return <p className="rounded border border-line-soft bg-zebra px-3 py-2 text-[12.5px] text-ink-soft">No active investor has money to put in. Add funds to an investor&apos;s wallet first.</p>;
  return (<>
    <div className="flex flex-col gap-2">
      {rows.map((r, i) => { const c = byId(r.investorId)!; const a = Number(r.amount) || 0; const big = a > Number(c.available) + 0.005;
        return (
          <div key={r.investorId} className="rounded-lg border border-line-soft px-2.5 py-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0"><div className="truncate font-medium">{c.name}</div><div className="text-[11px] text-ink-soft">has {fmt(c.available, sym)} · {fmt(c.locked, sym)} locked · {fmt(c.free, sym)} free{c.heldIn ? ` · in ${c.heldIn.label}` : ""}</div></div>
              <button type="button" className="text-[12px] text-red-700 hover:underline" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Remove ${c.name}`}>✕</button>
            </div>
            <div className="mt-1.5 grid grid-cols-[1fr_5.5rem] items-end gap-2">
              <Field label="Amount"><Input value={r.amount} onChange={(e) => set(i, { amount: e.target.value.replace(/[^0-9.]/g, "") })} inputMode="decimal" className={`text-right tabular-nums ${big ? "!border-red-500" : ""}`} aria-label={`${c.name}'s amount`} /></Field>
              <Field label="Profit %"><Input value={r.sharePct} onChange={(e) => set(i, { sharePct: e.target.value.replace(/[^0-9.]/g, "") })} inputMode="decimal" className="text-right tabular-nums" aria-label={`${c.name}'s profit %`} /></Field>
            </div>
            <div className="mt-1 text-[11px] text-ink-soft">{big ? <span className="text-red-700">More than they have</span> : purchaseTotal > 0 ? `${((a / purchaseTotal) * 100).toFixed(1)}% of this purchase` : ""}</div>
          </div>);
      })}
      {unused.length > 0 && (
        <Select value="" onChange={(e) => e.target.value && add(Number(e.target.value))} aria-label="Add an investor">
          <option value="">{rows.length ? "+ Add another investor" : "+ Add an investor"}</option>
          {unused.map((c) => <option key={c.id} value={c.id}>{c.name} — has {fmtPlain(c.available, sym)}</option>)}
        </Select>
      )}
    </div>
    {err?.stakes && <p className="text-[12px] text-red-700">{err.stakes.join(" ")}</p>}
    {rows.length > 0 && (held
      ? <p className="text-[12.5px] text-ink-soft">Paid from <b className="text-ink">{held.label}</b> — where their money came in.</p>
      : <MoneyFrom label="Investors' money is in" methods={methods} accounts={accounts} methodId={inv.m} accountId={inv.a} onChange={(m, a) => setInv({ m, a })} />)}
  </>);
}

function PayWithInvestorsModal({ purchaseId, docNo, total: purchaseTotal, due, methods: all, accounts, sym, onClose }: { purchaseId: number; docNo: string | null; total: number; due: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string; onClose: () => void }) {
  const router = useRouter(); const tz = useTimeZone(); const [pending, start] = useTransition();
  const methods = useMemo(() => all.filter((m) => m.kind !== "credit" && m.allowedInPurchase !== false), [all]);
  const cands = useInvestCandidates();
  const [rows, setRows] = useState<Row[]>([]);
  const [inv, setInv] = useState<{ m: number | null; a: number | null }>({ m: null, a: null });
  const [payRest, setPayRest] = useState(false);
  /** amount: null = all of what is left after the investors */
  const [rest, setRest] = useState<{ amount: string | null; m: number | null; a: number | null }>({ amount: null, m: null, a: null });
  const [paidAt, setPaidAt] = useState(() => localDay(new Date(), tz));
  const [note, setNote] = useState(""); const [err, setErr] = useState<Errors>();

  const total = stakesTotal(rows);
  const left = Decimal.max(new Decimal(due).minus(total), 0);
  const restAmount = rest.amount ?? left.toFixed(2);
  const over = total.gt(new Decimal(due).plus(0.005));

  const save = () => start(async () => {
    const r = await payPurchaseWithInvestors({
      purchaseId, paidAt, paymentMethodId: heldInFor(rows, cands) ? null : inv.m, accountId: heldInFor(rows, cands) ? null : inv.a, referenceNo: null, note: note || null,
      stakes: rows.map((x) => ({ investorId: x.investorId, amount: x.amount, sharePct: x.sharePct })),
      rest: payRest && Number(restAmount) > 0 ? { amount: restAmount, paymentMethodId: rest.m, accountId: rest.a } : null,
    });
    if (!r.ok) { setErr(r.error.fieldErrors); return toast(r.error.message, "error"); }
    toast(`${r.data.dealNo}: investors paid ${fmt(r.data.total, sym)}${Number(r.data.rest) > 0 ? `, the business ${fmt(r.data.rest, sym)}` : ""}`);
    onClose(); router.refresh();
  });

  return (
    <Modal title={`Pay with investors${docNo ? ` — ${docNo}` : ""}`} onClose={onClose} width="w-[560px]">
      <div className="flex flex-col gap-3">
        <p className="text-[12.5px] text-ink-soft">Their money is already in your accounts, so this pays the supplier from the account that holds it. It stays theirs — now in this stock — and comes back with their share of the profit when the stock sells.</p>
        <InvestorStakes cands={cands} rows={rows} setRows={setRows} inv={inv} setInv={setInv} due={due} purchaseTotal={purchaseTotal} methods={methods} accounts={accounts} sym={sym} err={err} />
        {!!cands?.length && (<>
          <dl className="grid grid-cols-[1fr_auto] gap-y-1 rounded border border-line-soft px-3 py-2 text-[13px]">
            <dt className="text-ink-soft">Still owed to the supplier</dt><dd className="text-right tabular-nums">{fmt(due, sym)}</dd>
            <dt className="text-ink-soft">Investors pay</dt><dd className={`text-right font-semibold tabular-nums ${over ? "text-red-700" : "text-accent-2"}`}>{fmt(total.toFixed(2), sym)}</dd>
            <dt className="text-ink-soft">The rest</dt><dd className="text-right tabular-nums">{fmt(left.toFixed(2), sym)}</dd>
          </dl>
          {left.gt(0.005) && (<>
            <Checkbox label={`Pay the rest (${fmt(left.toFixed(2), sym)}) now from the business's money`} checked={payRest} onChange={(e) => setPayRest(e.target.checked)} />
            {payRest && (
              <div className="grid grid-cols-[8rem_1fr] items-end gap-2">
                <Field label="Amount"><Input value={restAmount} onChange={(e) => setRest({ ...rest, amount: e.target.value })} inputMode="decimal" className="text-right" /></Field>
                <MoneyFrom label="Paid from" methods={methods} accounts={accounts} methodId={rest.m} accountId={rest.a} onChange={(m, a) => setRest({ ...rest, m, a })} />
              </div>
            )}
          </>)}
          <div className="grid grid-cols-[10rem_1fr] gap-2">
            <Field label="Paid on"><Input type="date" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} /></Field>
            <Field label="Note" error={err?.note}><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          </div>
        </>)}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="button" variant="money" onClick={save} disabled={pending || !stakesReady(rows, cands, inv) || total.lte(0) || over}>{pending ? "Saving…" : `Pay ${fmt(total.plus(payRest ? Number(restAmount) || 0 : 0).toFixed(2), sym)}`}</Button>
        </div>
      </div>
    </Modal>
  );
}

/** Undo a deal (before any of its stock is sold): the investors' payment comes off the purchase, their money comes back. */
export function UndoInvestmentButton({ id, dealNo }: { id: number; dealNo: string }) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter();
  return (<>
    <button type="button" onClick={() => setOpen(true)} className="rounded px-1.5 py-0.5 text-[12px] text-red-700 hover:bg-red-50">Undo investment</button>
    <ConfirmDialog open={open} title={`Undo ${dealNo}`} confirmLabel="Undo" pending={pending}
      message="The investors' payment comes off this purchase (it is owed to the supplier again) and their money goes back to them — locked money back to locked."
      onCancel={() => setOpen(false)}
      onConfirm={() => start(async () => { const r = await undoInvestment({ id, reason: null }); setOpen(false); if (r.ok) { toast(`${dealNo} undone`); router.refresh(); } else toast(r.error.message, "error"); })} />
  </>);
}

export type SettleStake = { investorId: number; name: string; amount: string; profit: string };
const MODES = [
  { value: "keep", label: "Keep in wallet", hint: "back as it was: locked for the next deal" },
  { value: "free", label: "Keep in wallet, free", hint: "they may spend or withdraw it" },
  { value: "pay", label: "Pay to them now", hint: "capital + profit handed over" },
] as const;

/**
 * Settle a deal (from the Investments page, the investor page or the purchase): each investor's capital comes back and
 * their share of the profit is paid. Per investor: keep it in the wallet (locked as it was, or free) or pay it to them
 * now — one "Investment return paid" refund from the account chosen, shown on their contact statement with the capital
 * and the profit. Before everything is sold, what is left stays with the shop at cost.
 */
export function SettleDealButton({ id, dealNo, allSold, toInvestors, sym, stakes = [], methods = [], accounts = [], canPay = false, small = false }: {
  id: number; dealNo: string; allSold: boolean; toInvestors: string; sym: string;
  stakes?: SettleStake[]; methods?: PaymentMethodOption[]; accounts?: PaymentAccountOption[]; /** payment.refund */ canPay?: boolean; small?: boolean;
}) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter(); const tz = useTimeZone();
  const [paidAt, setPaidAt] = useState(() => localDay(new Date(), tz));
  const [modes, setModes] = useState<Record<number, "keep" | "free" | "pay">>({});
  const [from, setFrom] = useState<{ m: number | null; a: number | null }>({ m: null, a: null });
  const [ref, setRef] = useState("");
  const modeOf = (inv: number) => modes[inv] ?? "keep";
  const paying = stakes.filter((x) => modeOf(x.investorId) === "pay");
  const payTotal = paying.reduce((a, x) => a.plus(x.amount).plus(x.profit), new Decimal(0));
  const save = () => start(async () => {
    const r = await settleInvestment({ id, paidAt, modes: stakes.map((x) => ({ investorId: x.investorId, mode: modeOf(x.investorId) })), paymentMethodId: paying.length ? from.m : null, accountId: paying.length ? from.a : null, referenceNo: ref || null });
    if (!r.ok) return toast(r.error.message, "error");
    toast(`${r.data.dealNo} settled: ${fmt(r.data.toInvestors, sym)} profit to investors${r.data.paidOut ? `, paid to ${r.data.paidOut}` : ""}, ${fmt(r.data.owner, sym)} to the shop`);
    setOpen(false); router.refresh();
  });
  return (<>
    <Button type="button" variant={allSold ? "money" : "secondary"} className={small ? "!h-[26px] !px-2 !text-[12px]" : undefined} onClick={() => setOpen(true)}>{allSold ? "Settle deal" : "Settle now"}</Button>
    {open && (
      <Modal title={`Settle ${dealNo}`} onClose={() => setOpen(false)} width="w-[560px]">
        <div className="flex flex-col gap-3 text-left text-[13px] font-normal">
          {!allSold && <p className="rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[12.5px]">Not all of this stock is sold. What is left becomes the shop&apos;s at cost, and its later sales are the shop&apos;s profit.</p>}
          {stakes.length ? (
            <table className="dt">
              <thead><tr><th>Investor</th><th className="num">Capital</th><th className="num">Profit</th><th>Where it goes</th></tr></thead>
              <tbody>{stakes.map((x) => (
                <tr key={x.investorId}>
                  <td className="font-medium">{x.name}</td>
                  <td className="num">{fmt(x.amount, sym)}</td>
                  <td className="num text-accent-2">{fmt(x.profit, sym)}</td>
                  <td>
                    <Select value={modeOf(x.investorId)} onChange={(e) => setModes((m) => ({ ...m, [x.investorId]: e.target.value as "keep" | "free" | "pay" }))} className="!h-[28px]" aria-label={`Where ${x.name}'s money goes`}>
                      {MODES.filter((o) => o.value !== "pay" || canPay).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </Select>
                    <div className="mt-0.5 text-[11px] text-ink-soft">{MODES.find((o) => o.value === modeOf(x.investorId))!.hint}{modeOf(x.investorId) === "pay" ? ` · ${fmt(new Decimal(x.amount).plus(x.profit).toFixed(2), sym)}` : ""}</div>
                  </td>
                </tr>))}</tbody>
            </table>
          ) : <p>Each investor&apos;s money comes back to them (what was locked goes back to locked), and <b>{fmt(toInvestors, sym)}</b> profit is paid into their wallets.</p>}
          {paying.length > 0 && (<div className="rounded border border-line p-2">
            <p className="mb-1.5 text-[12.5px]">Pay <b>{fmt(payTotal.toFixed(2), sym)}</b> to {paying.map((x) => x.name).join(", ")} now. It shows on their statement as &ldquo;Investment return paid&rdquo; with the capital and the profit.</p>
            <MoneyFrom label="Paid with" methods={methods} accounts={accounts} methodId={from.m} accountId={from.a} onChange={(m, a) => setFrom({ m, a })} />
            {!from.m && <p className="mt-1 text-[11.5px] text-ink-soft">Not picked: paid from the account that holds the investors&apos; money.</p>}
            <Field label="Reference (optional)"><Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder={dealNo} /></Field>
          </div>)}
          <p className="text-[12px] text-ink-soft">The profit is booked as the expense &ldquo;Investors&apos; profit share&rdquo;, paid from the account that holds the investors&apos; money, and the same amount goes into each wallet — that account&apos;s balance does not change.</p>
          <Field label="Settled on"><Input type="date" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} className="!w-44" /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="button" variant="money" onClick={save} disabled={pending}>{pending ? "Settling…" : paying.length ? `Settle and pay ${fmt(payTotal.toFixed(2), sym)}` : "Settle"}</Button>
          </div>
        </div>
      </Modal>
    )}
  </>);
}
