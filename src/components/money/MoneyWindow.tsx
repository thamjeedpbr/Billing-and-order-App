"use client";
import { branchRepick, payChoices } from "@/lib/payments/branch-accounts";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { Alert, Badge, Button, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { useMinimisable } from "@/components/ui/useMinimisable";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { TypeAheadCell } from "@/components/grid/TypeAheadCell";
import { gridCell, useGridNav } from "@/components/grid/useGridNav";
import { StatementButton } from "@/components/money/StatementModal";
import { MoneyTabs } from "@/components/money/JournalWindow";
import { accountBalances, cancelMoneyVoucher, createExpenseHead, partySnapshot, postMoneyVoucher, searchMoneyParties, voucherEntries, type PartyOption, type PartySnapshot, type VoucherEntry } from "@/lib/services/money";
import type { RowMode } from "@/lib/services/money-post";

type Dir = "in" | "out";
type Row = { key: number; party: PartyOption | null; mode: RowMode | ""; amount: string; via: string; ref: string; narration: string };

const MODE_LABEL: Record<RowMode, string> = {
  dues: "Against dues", advance: "Advance", opening: "Opening balance", refund: "Refund",
  expense: "Expense", salary: "Salary (paid now)", staff_advance: "Pay balance / advance", staff_other: "Other expense (staff)", transfer: "Transfer", ledger: "Ledger entry",
};
const KIND_TAG: Record<string, string> = { contact: "", expense: "expense", staff: "staff", account: "account", ledger: "ledger" };
const COLS = 7; // who · kind · amount · method · account · ref · narration

let seq = 1;
const nextKey = () => Date.now() * 1000 + (seq++ % 1000);
const blank = (via: string): Row => ({ key: nextKey(), party: null, mode: "", amount: "", via, ref: "", narration: "" });
const filled = (r: Row) => r.party != null || Number(r.amount) > 0;

/** The side a contact row is seen from: dues on Receive are a customer's, on Pay a supplier's; a refund flips it. */
const sideOf = (dir: Dir, r: Row): "customer" | "supplier" | null => {
  if (r.party?.kind !== "contact") return null;
  const refund = r.mode === "refund";
  return (dir === "in") !== refund ? "customer" : "supplier";
};
const snapKey = (dir: Dir, r: Row) => (r.party ? `${r.party.kind}:${r.party.id}:${sideOf(dir, r) ?? ""}` : "");

export function MoneyWindow({ initialTab, initialParty = null, methods: allMethods, accounts: allAccounts, locations, defaultLocationId, sym, today, canCancel, canStatement, canNewHead }: {
  initialTab: Dir; initialParty?: PartyOption | null; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; locations: Array<{ id: number; name: string }>;
  defaultLocationId: number | null; sym: string; today: string; canCancel: boolean; canStatement: boolean; canNewHead: boolean;
}) {
  const tz = useTimeZone();
  const router = useRouter();
  const { ask, askReason, confirmDialog } = useConfirm();
  // one key per voucher being typed (review M2): a double click or a retry after a lost answer posts it once
  const clientKey = useRef(crypto.randomUUID());
  const [tab, setTab] = useState<Dir>(initialTab);
  const [date, setDate] = useState(today);
  const [locationId, setLocationId] = useState(String(defaultLocationId ?? locations[0]?.id ?? ""));
  const [note, setNote] = useState("");

  // How + where: a method (cash, UPI, card, bank…) and the account the money lands in / leaves from. A row's `via` is
  // "methodId:accountId". The account list is the method's linked accounts (all open accounts when none are linked);
  // with exactly one — or the method's default — it is picked for you, otherwise it must be chosen.
  // A branch with its own payment accounts shows only its ways of paying.
  const { methods, accounts } = useMemo(() => payChoices(allMethods, allAccounts, Number(locationId) || null), [allMethods, allAccounts, locationId]);
  const payMethods = useMemo(() => methods.filter((m) => m.kind !== "credit"), [methods]);
  const accountsFor = useCallback((methodId: string) => {
    const m = payMethods.find((x) => String(x.id) === methodId);
    if (!m) return [];
    const linked = getAccountsForMethod(m, accounts);
    return linked.length ? linked : accounts;
  }, [payMethods, accounts]);
  const viaFor = useCallback((methodId: string) => {
    const m = payMethods.find((x) => String(x.id) === methodId);
    const opts = accountsFor(methodId);
    const def = m?.defaultAccountId && opts.some((a) => a.id === m.defaultAccountId) ? m.defaultAccountId : opts.length === 1 ? opts[0]!.id : "";
    return `${methodId}:${def}`;
  }, [payMethods, accountsFor]);
  const validVia = (v: string) => { const [m, a] = v.split(":"); return payMethods.some((x) => String(x.id) === m) && (!a || accountsFor(m!).some((x) => String(x.id) === a)); };
  const cashVia = useMemo(() => {
    const cash = payMethods.find((m) => m.kind === "cash") ?? payMethods[0];
    return cash ? viaFor(String(cash.id)) : "";
  }, [payMethods, viaFor]);
  /** New rows start with the last method + account used on this tab (remembered on this device), else cash. Event handlers only — never during render. */
  const defaultVia = (d: Dir) => {
    try { const v = localStorage.getItem(`money.via.${d}`); if (v && validVia(v)) return v; } catch { /* private mode */ }
    return cashVia;
  };

  // there is always one empty row at the bottom to type into: filling the last row adds the next (with the same "paid via")
  const withTail = (rs: Row[]) => (rs.length && !filled(rs.at(-1)!) ? rs : [...rs, blank(rs.at(-1)?.via ?? cashVia)]);
  const [rows, setRows] = useState<Row[]>(() => (initialParty ? withTail([{ ...blank(cashVia), party: initialParty, mode: initialParty.modes[0] ?? "" }]) : [blank(cashVia)]));

  const pickLocation = (v: string) => {
    setLocationId(v);
    const next = payChoices(allMethods, allAccounts, Number(v) || null).methods.filter((m) => m.kind !== "credit");
    if (!branchRepick(next, null)) return; // no branch has its own accounts: the rows keep theirs
    setRows((rs) => rs.map((r) => { const to = branchRepick(next, r.via.split(":")[0])!; return { ...r, via: `${to.method?.id ?? ""}:${to.accountId ?? ""}` }; }));
  };

  const [focusRow, setFocusRow] = useState(0);
  const [snaps, setSnaps] = useState<Record<string, PartySnapshot | null | "loading">>({});
  const [rowErr, setRowErr] = useState<Record<number, string>>({});
  const [formErr, setFormErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [entries, setEntries] = useState<VoucherEntry[] | null>(null);

  const loadSnap = useCallback((dir: Dir, r: Row) => {
    const k = snapKey(dir, r); if (!k || k in snaps) return;
    setSnaps((m) => ({ ...m, [k]: "loading" }));
    partySnapshot(r.party!.kind, r.party!.id, sideOf(dir, r)).then((s) => setSnaps((m) => ({ ...m, [k]: s })), () => setSnaps((m) => ({ ...m, [k]: null })));
  }, [snaps]);
  const refreshEntries = useCallback(() => { voucherEntries(tab, date).then(setEntries, () => setEntries([])); }, [tab, date]);
  useEffect(() => { refreshEntries(); }, [refreshEntries]);

  const switchTab = async (d: Dir) => {
    if (d === tab) return;
    if (rows.some(filled) && !(await ask({ title: `Switch to ${d === "in" ? "Receive" : "Pay"}?`, message: "The rows you typed here are not saved and will be cleared.", confirmLabel: "Clear and switch" }))) return;
    setTab(d); setEntries(null); setRows([blank(defaultVia(d))]); setRowErr({}); setFormErr(null); setFocusRow(0);
    router.replace(`/money?tab=${d === "in" ? "receive" : "pay"}`, { scroll: false });
  };

  const patch = (i: number, p: Partial<Row>) => { setRows((rs) => withTail(rs.map((r, j) => (j === i ? { ...r, ...p } : r)))); setRowErr((e) => { const n = { ...e }; delete n[i]; return n; }); };
  const remove = (i: number) => setRows((rs) => withTail(rs.filter((_, j) => j !== i)));
  const table = useRef<HTMLTableElement>(null);
  const grid = useGridNav(table, { cols: COLS, rows: rows.length, onDeleteRow: remove, onDuplicateRow: (i) => setRows((rs) => withTail([...rs.slice(0, i + 1), { ...rs[i]!, key: nextKey() }, ...rs.slice(i + 1)])) });

  const pickParty = (i: number, p: PartyOption) => {
    const mode: RowMode | "" = p.modes[0] ?? "";
    const r = { ...rows[i]!, party: p, mode };
    patch(i, { party: p, mode });
    loadSnap(tab, r);
    grid.focusCell(i, p.modes.length > 1 ? 1 : 2);
  };
  const newHead = async (i: number, name: string) => {
    if (!name) { toast("Type the expense head's name first", "error"); return; }
    const res = await createExpenseHead({ name });
    if (!res.ok) { toast(res.error.message, "error"); return; }
    pickParty(i, { kind: "expense", id: res.data.id, name: res.data.name, sub: "Expense", modes: ["expense"] });
  };

  const live = rows.filter(filled);
  const total = live.reduce((a, r) => a + (Number(r.amount) || 0), 0);
  const focused = rows[focusRow];
  const snapRaw = focused?.party ? snaps[snapKey(tab, focused)] : undefined;
  const snap = snapRaw === "loading" ? undefined : snapRaw;

  /** What the party's figure becomes after this row (shown in the grid and the side panel). */
  const after = (r: Row) => {
    const s = r.party ? snaps[snapKey(tab, r)] : null; const amt = Number(r.amount) || 0;
    if (!s || s === "loading" || s.balance == null || !amt) return null;
    const b = Number(s.balance);
    if (r.party!.kind === "contact") return r.mode === "refund" ? b + amt : b - amt;
    if (r.party!.kind === "account") return tab === "out" ? b + amt : b - amt;
    if (r.party!.kind === "ledger") return null;
    if (r.party!.kind === "staff") return s.side ? null : (Number(s.balance) || 0) + (tab === "out" ? amt : -amt) * (r.mode === "staff_advance" ? 1 : 0);
    return b + amt;
  };

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (saving) return;
    setFormErr(null); setRowErr({});
    const errs: Record<number, string> = {};
    rows.forEach((r, i) => {
      if (!filled(r)) return;
      if (!r.party) errs[i] = "Pick who"; else if (!r.mode) errs[i] = "Pick what it is"; else if (!(Number(r.amount) > 0)) errs[i] = "Enter the amount"; else if (!r.via.split(":")[0]) errs[i] = "Pick how it was paid"; else if (!r.via.split(":")[1] && accountsFor(r.via.split(":")[0]!).length > 1) errs[i] = "Pick the account (cash drawer, which bank…)";
    });
    if (Object.keys(errs).length) { setRowErr(errs); toast("Check the highlighted rows", "error"); return; }
    if (!live.length) { toast("Add at least one row", "error"); grid.focusCell(0, 0); return; }
    const idx = rows.map((r, i) => (filled(r) ? i : -1)).filter((i) => i >= 0);
    // paying out more than an account holds is allowed (money can come in later the same day) but never silently
    if (tab === "out") {
      const outOf = new Map<number, number>();
      for (const r of live) { const a = Number(r.via.split(":")[1]); if (a) outOf.set(a, (outOf.get(a) ?? 0) + (Number(r.amount) || 0)); }
      const bal = outOf.size ? await accountBalances([...outOf.keys()]).catch(() => ({} as Record<number, string>)) : {};
      const short = [...outOf].map(([a, amt]) => ({ a, after: Number(bal[a] ?? NaN) - amt })).filter((x) => x.after < -0.005);
      if (short.length) {
        const names = short.map((x) => `${accounts.find((ac) => ac.id === x.a)?.name ?? "The account"} goes to ${fmt((x.after).toFixed(2), sym)}`).join("; ");
        if (!(await ask({ title: "Pay more than the account holds?", message: `${names}. Save anyway, or check the account and amounts first.`, confirmLabel: "Save anyway" }))) return;
      }
    }
    setSaving(true);
    const res = await postMoneyVoucher({
      direction: tab, date, locationId, note: note || null, clientKey: clientKey.current,
      rows: live.map((r) => { const [m, a] = r.via.split(":"); return { partyKind: r.party!.kind, partyId: r.party!.id, mode: r.mode, amount: r.amount, paymentMethodId: m, accountId: a || null, referenceNo: r.ref || null, narration: r.narration || null }; }),
    });
    setSaving(false);
    if (!res.ok) {
      const fe = res.error.fieldErrors ?? {};
      const m: Record<number, string> = {};
      for (const [k, v] of Object.entries(fe)) { const hit = /^rows\.(\d+)/.exec(k); if (hit) m[idx[Number(hit[1])]!] = v[0] ?? res.error.message; }
      if (Object.keys(m).length) setRowErr(m); else setFormErr(res.error.message);
      toast(res.error.message, "error");
      return;
    }
    try { localStorage.setItem(`money.via.${tab}`, live.at(-1)!.via); } catch { /* ignore */ }
    clientKey.current = crypto.randomUUID();
    toast(`${res.data.docNo} saved · ${fmt(res.data.total, sym)}`);
    setRows([blank(defaultVia(tab))]); setSnaps({}); setNote(""); setFocusRow(0);
    refreshEntries(); router.refresh(); grid.focusCell(0, 0);
  };

  const cancelVoucher = async (id: number, docNo: string) => {
    const reason = await askReason({ title: `Cancel ${docNo}?`, message: "Every entry on this voucher is reversed: bills it paid reopen and expenses it created are cancelled.", confirmLabel: "Cancel voucher", reasonLabel: "Why is it cancelled?" });
    if (reason == null) return;
    const res = await cancelMoneyVoucher({ id, reason });
    if (!res.ok) { toast(res.error.message, "error"); return; }
    toast(`${docNo} cancelled`); setSnaps({}); refreshEntries(); router.refresh();
  };

  // Minimise: the rows typed so far wait in the dock and come back on this tab as they were
  const min = useMinimisable<{ tab: Dir; date: string; locationId: string; note: string; rows: Row[] }>({
    title: tab === "in" ? "Money in (many)" : "Money out (many)", icon: "book", href: `/money?tab=${tab === "in" ? "receive" : "pay"}`,
    subtitle: () => `${live.length} ${live.length === 1 ? "row" : "rows"}, ${fmt(total.toFixed(2), sym)}`,
    getState: () => ({ tab, date, locationId, note, rows }),
    applyState: (st) => {
      const rs = withTail(st.rows.map((r) => ({ ...r, key: nextKey() })));
      setTab(st.tab); setDate(st.date); setLocationId(st.locationId); setNote(st.note); setRows(rs); setRowErr({}); setFormErr(null); setFocusRow(0);
      for (const r of rs) if (r.party) loadSnap(st.tab, r);
    },
  });

  const cellCls = "h-[30px] w-full rounded-none border-0 bg-transparent px-2 text-[13px] focus:bg-white focus:outline focus:outline-2 focus:outline-brand/50";
  const isIn = tab === "in";

  return (
    <>
    {/* outside the voucher form: the dialog's own submit button must not submit the voucher */}
    {confirmDialog}
    <form onSubmit={save} data-hotkey-form className="contents">
      <EditorLayout backHref="/dashboard" title="Money" subtitle={isIn ? "Receive — collections, advances, refunds from suppliers, money into an account" : "Pay — suppliers, expenses, salary, refunds, transfers between accounts"}
        hints={[["Enter", "Next cell"], ["Ctrl+Del", "Remove row"], ["Ctrl+S", "Save"], ["Alt+M", "Minimise"]]}
        onMinimise={min.minimise} restored={min.restored}
        actions={canStatement ? <StatementButton variant="secondary" sym={sym} /> : undefined}
        side={<>
          <SideSection title={focused?.party ? `Row ${focusRow + 1}` : "Selected party"}>
            {!focused?.party && <p className="text-[12.5px] text-ink-soft">Pick who in a row to see their balance, advance and open bills here.</p>}
            {focused?.party && snapRaw === "loading" && <p className="text-[12.5px] text-ink-soft">Loading…</p>}
            {focused?.party && snapRaw === null && <p className="text-[12.5px] text-ink-soft">No details to show for {focused.party.name}.</p>}
            {focused?.party && snap && (
              <div className="flex flex-col gap-2 text-[13px]">
                <div><div className="font-semibold">{snap.title}</div>{snap.sub && <div className="text-[11.5px] text-ink-soft">{snap.sub}</div>}</div>
                {snap.balance != null && <div className="flex justify-between"><span className="text-ink-soft">{snap.balanceLabel}</span><span className={`font-semibold tabular-nums ${Number(snap.balance) > 0 && snap.side ? "text-accent-2" : ""}`}>{fmt(snap.balance, sym)}</span></div>}
                {snap.advance != null && Number(snap.advance) > 0 && <div className="flex justify-between"><span className="text-ink-soft">Advance held</span><span className="tabular-nums text-accent">{fmt(snap.advance, sym)}</span></div>}
                {after(focused) != null && <div className="flex justify-between border-t border-line-soft pt-1"><span className="text-ink-soft">After this row</span><span className="font-semibold tabular-nums">{fmt(after(focused)!, sym)}</span></div>}
                {snap.openBills.length > 0 && (
                  <div><div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Open bills (oldest first)</div>
                    <ul className="divide-y divide-line-soft text-[12.5px]">{snap.openBills.map((b) => <li key={b.id} className="flex justify-between py-1"><span><span className="font-mono">{b.docNo ?? `#${b.id}`}</span> <span className="text-ink-soft">{fmtDate(b.date, tz)}</span></span><span className="tabular-nums">{fmt(b.due, sym)}</span></li>)}</ul></div>
                )}
                {snap.recent.length > 0 && (
                  <div><div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Last entries</div>
                    <ul className="divide-y divide-line-soft text-[12px]">{snap.recent.map((r, k) => <li key={k} className="flex justify-between gap-2 py-1"><span className="truncate"><span className="text-ink-soft">{fmtDate(r.date, tz)}</span> {r.label}</span><span className="tabular-nums">{fmt(r.amount, sym)}</span></li>)}</ul></div>
                )}
              </div>
            )}
          </SideSection>
          <SideSection title="Voucher">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Date" required><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
              <Field label="Branch" required><Select value={locationId} onChange={(e) => pickLocation(e.target.value)}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
            </div>
            <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Printed on the voucher" /></Field>
          </SideSection>
        </>}
        footer={<div className="flex flex-col gap-2">
          <div className="flex items-center justify-between"><span className="text-[12.5px] text-ink-soft">{live.length} {live.length === 1 ? "row" : "rows"} · {isIn ? "received" : "paid"}</span><span className="text-[18px] font-bold tabular-nums">{fmt(total, sym)}</span></div>
          <Button type="submit" disabled={saving || !live.length} hotkey="Ctrl+S" className="w-full justify-center">{saving ? "Saving…" : isIn ? "Save receipt" : "Save payment"}</Button>
        </div>}
      >
        <MoneyTabs current={tab} onSwitch={(d) => void switchTab(d)} />
        <p className="-mt-2 mb-3 text-[12px] text-ink-soft">One row per entry — type a name, pick what it is, enter the amount. Everything is saved together as one {isIn ? "receipt" : "payment"} voucher.</p>
        {formErr && <div className="mb-2"><Alert>{formErr}</Alert></div>}

        <div className="overflow-x-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table ref={table} onKeyDown={grid.onKeyDown} className="dt min-w-[900px] [&_td]:!p-0 [&_td]:align-middle">
            <thead><tr>
              <th className="w-8">#</th><th className="min-w-[220px]">{isIn ? "Received from" : "Paid to"}</th><th className="w-[150px]">What</th><th className="num w-[120px]">Amount</th>
              <th className="w-[110px]">{isIn ? "Received by" : "Paid by"}</th><th className="w-[160px]">{isIn ? "Into account" : "From account"}</th><th className="w-[120px]">Ref / cheque</th><th>Narration</th><th className="num w-[120px]">Balance after</th><th className="w-8" />
            </tr></thead>
            <tbody>
              {rows.map((r, i) => {
                const a = after(r); const err = rowErr[i];
                return (
                  <tr key={r.key} className={`${err ? "bg-red-50" : focusRow === i ? "bg-sel/40" : ""}`} onFocus={() => { setFocusRow(i); if (r.party) loadSnap(tab, r); }}>
                    <td className="!px-2 text-center text-[12px] text-ink-soft">{i + 1}</td>
                    <td className="relative">
                      <TypeAheadCell<PartyOption>
                        value={r.party ? r.party.name : ""}
                        placeholder={i === rows.length - 1 ? "Type a name…" : ""}
                        className={cellCls}
                        inputProps={{ ...gridCell(i, 0), "aria-label": `Row ${i + 1} party` }}
                        search={(q) => searchMoneyParties(q, tab)}
                        optionKey={(o) => `${o.kind}:${o.id}`}
                        renderOption={(o) => <div className="flex items-center justify-between gap-2"><span className="truncate font-medium">{o.name}</span><span className="shrink-0 text-[11px] text-ink-soft">{o.sub}</span></div>}
                        onPick={(o) => pickParty(i, o)}
                        extras={(t) => (!isIn && canNewHead && t ? [{ label: `+ New expense head "${t}"`, hint: "creates it", onSelect: (name) => void newHead(i, name) }] : [])}
                      />
                      {r.party && KIND_TAG[r.party.kind] && <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 rounded bg-zebra px-1 text-[10px] uppercase text-ink-soft">{KIND_TAG[r.party.kind]}</span>}
                      {err && <div className="px-2 pb-1 text-[11.5px] text-red-700">{err}</div>}
                    </td>
                    <td>
                      <select {...gridCell(i, 1)} value={r.mode} onChange={(e) => { const m = e.target.value as RowMode; patch(i, { mode: m }); if (r.party) loadSnap(tab, { ...r, mode: m }); }} className={cellCls} aria-label={`Row ${i + 1} what`}>
                        {!r.party && <option value="">—</option>}
                        {(r.party?.modes ?? []).map((m) => <option key={m} value={m}>{m === "transfer" ? (isIn ? "Transfer from" : "Transfer to") : m === "staff_advance" && isIn ? "Advance returned" : MODE_LABEL[m]}</option>)}
                      </select>
                    </td>
                    <td><input {...gridCell(i, 2)} value={r.amount} onChange={(e) => patch(i, { amount: e.target.value.replace(/[^\d.]/g, "") })} onFocus={(e) => e.currentTarget.select()} inputMode="decimal" className={`${cellCls} text-right tabular-nums`} aria-label={`Row ${i + 1} amount`} /></td>
                    <td>
                      <select {...gridCell(i, 3)} value={r.via.split(":")[0]} onChange={(e) => patch(i, { via: viaFor(e.target.value) })} className={cellCls} aria-label={`Row ${i + 1} method`}>
                        {payMethods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                      </select>
                    </td>
                    <td>
                      {(() => {
                        const [mId = "", aId = ""] = r.via.split(":"); const opts = accountsFor(mId);
                        return (
                          <select {...gridCell(i, 4)} value={aId} onChange={(e) => patch(i, { via: `${mId}:${e.target.value}` })} className={`${cellCls} ${!aId && opts.length > 1 ? "text-accent-2" : ""}`} aria-label={`Row ${i + 1} account`}>
                            {(!aId || opts.length > 1) && <option value="">{opts.length > 1 ? "— pick account —" : "Default"}</option>}
                            {opts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                          </select>
                        );
                      })()}
                    </td>
                    <td><input {...gridCell(i, 5)} value={r.ref} onChange={(e) => patch(i, { ref: e.target.value })} className={cellCls} aria-label={`Row ${i + 1} reference`} /></td>
                    <td><input {...gridCell(i, 6)} value={r.narration} onChange={(e) => patch(i, { narration: e.target.value })} className={cellCls} aria-label={`Row ${i + 1} narration`} /></td>
                    <td className="!px-2 text-right text-[12.5px] tabular-nums text-ink-soft">{a != null ? fmt(a, sym) : ""}</td>
                    <td className="text-center">{filled(r) && <button type="button" tabIndex={-1} onClick={() => remove(i)} className="px-1.5 text-red-700" title="Remove row (Ctrl+Delete)">✕</button>}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr><td colSpan={3} className="!px-2 py-1.5 text-right text-[12.5px] font-semibold">Total</td><td className="!px-2 text-right font-bold tabular-nums">{fmt(total, sym)}</td><td colSpan={6} /></tr></tfoot>
          </table>
        </div>

        <div className="mt-5">
          <div className="mb-1.5 flex items-baseline gap-2"><h2 className="text-[13.5px] font-semibold">{isIn ? "Received" : "Paid"} on {fmtDate(date, tz)}</h2><span className="text-[12px] text-ink-soft">entries saved from this window</span></div>
          {entries == null ? <p className="text-[12.5px] text-ink-soft">Loading…</p> : !entries.length ? <p className="text-[12.5px] text-ink-soft">Nothing yet.</p> : (
            <div className="overflow-x-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
              <table className="dt">
                <thead><tr><th>Voucher</th><th>Party</th><th>What</th><th>Via</th><th>Ref</th><th>Narration</th><th className="num">Amount</th><th /></tr></thead>
                <tbody>
                  {entries.map((e, k) => {
                    const first = k === 0 || entries[k - 1]!.voucherId !== e.voucherId;
                    return (
                      <tr key={e.paymentId} className={e.cancelled ? "text-ink-soft line-through" : undefined}>
                        <td className="font-mono">{first ? e.docNo : ""}{first && e.cancelled && <> <Badge tone="red">cancelled</Badge></>}</td>
                        <td>{e.party}</td><td>{e.what}</td><td>{[e.method, e.account].filter(Boolean).join(" · ")}</td><td>{e.ref ?? ""}</td><td className="max-w-[240px] truncate">{e.note ?? ""}</td>
                        <td className="num font-semibold">{fmt(e.amount, sym)}</td>
                        <td className="text-right">{first && canCancel && !e.cancelled && <button type="button" onClick={() => void cancelVoucher(e.voucherId, e.docNo)} className="text-[12px] text-red-700 hover:underline">Cancel</button>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </EditorLayout>
    </form>
    </>
  );
}
