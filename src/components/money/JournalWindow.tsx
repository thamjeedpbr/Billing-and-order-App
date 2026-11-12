"use client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { Alert, Badge, Button, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { TypeAheadCell } from "@/components/grid/TypeAheadCell";
import { gridCell, useGridNav } from "@/components/grid/useGridNav";
import { PostSalariesButton } from "@/components/money/PostSalaries";
import { cancelJournal, createJournal, journalEntries, searchLedgersAction, type JournalEntry, type LedgerOption } from "@/lib/services/accounts";

type Row = { key: number; dr: LedgerOption | null; cr: LedgerOption | null; amount: string; narration: string };
let seq = 1;
const nextKey = () => Date.now() * 1000 + (seq++ % 1000);
const blank = (): Row => ({ key: nextKey(), dr: null, cr: null, amount: "", narration: "" });
const filled = (r: Row) => !!r.dr || !!r.cr || Number(r.amount) > 0;
const withTail = (rs: Row[]) => (rs.length && !filled(rs.at(-1)!) ? rs : [...rs, blank()]);

/**
 * Journal voucher (modules/accounting.md §Journal), SherAcc style: each row debits one account and credits another.
 * Any ledger: customer / supplier (by side), cash / bank, expense head, chart ledger, built-in ledger.
 * e.g. a customer paid our supplier directly → Dr supplier, Cr customer: both dues drop, cash untouched.
 */
export function JournalWindow({ locations, defaultLocationId, sym, today, canCancel }: {
  locations: Array<{ id: number; name: string }>; defaultLocationId: number | null; sym: string; today: string; canCancel: boolean;
}) {
  const tz = useTimeZone();
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [date, setDate] = useState(today);
  const [locationId, setLocationId] = useState(String(defaultLocationId ?? locations[0]?.id ?? ""));
  const [narration, setNarration] = useState("");
  const [rows, setRows] = useState<Row[]>(() => [blank()]);
  const [rowErr, setRowErr] = useState<Record<number, string>>({});
  const [formErr, setFormErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [entries, setEntries] = useState<JournalEntry[] | null>(null);

  const refresh = useCallback(() => { journalEntries(date).then(setEntries, () => setEntries([])); }, [date]);
  useEffect(() => { refresh(); }, [refresh]);

  const patch = (i: number, p: Partial<Row>) => { setRows((rs) => withTail(rs.map((r, j) => (j === i ? { ...r, ...p } : r)))); setRowErr((e) => { const n = { ...e }; delete n[i]; return n; }); };
  const table = useRef<HTMLTableElement>(null);
  const grid = useGridNav(table, { cols: 4, rows: rows.length, onDeleteRow: (i) => setRows((rs) => withTail(rs.filter((_, j) => j !== i))) });

  const live = rows.filter(filled);
  const total = live.reduce((a, r) => a + (Number(r.amount) || 0), 0);

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (saving) return;
    setFormErr(null);
    const errs: Record<number, string> = {};
    rows.forEach((r, i) => {
      if (!filled(r)) return;
      if (!r.dr) errs[i] = "Pick the debit account"; else if (!r.cr) errs[i] = "Pick the credit account"; else if (!(Number(r.amount) > 0)) errs[i] = "Enter the amount";
      else if (r.dr.key.replace(/:[cs]$/, "") === r.cr.key.replace(/:[cs]$/, "")) errs[i] = "Debit and credit must differ";
    });
    setRowErr(errs);
    if (Object.keys(errs).length) { toast("Check the highlighted rows", "error"); return; }
    if (!live.length) { toast("Add at least one row", "error"); grid.focusCell(0, 0); return; }
    const idx = rows.map((r, i) => (filled(r) ? i : -1)).filter((i) => i >= 0);
    setSaving(true);
    const res = await createJournal({ date, locationId, narration: narration || null, rows: live.map((r) => ({ drKey: r.dr!.key, crKey: r.cr!.key, amount: r.amount, narration: r.narration || null })) });
    setSaving(false);
    if (!res.ok) {
      const m: Record<number, string> = {};
      for (const [k, v] of Object.entries(res.error.fieldErrors ?? {})) { const hit = /^rows\.(\d+)/.exec(k); if (hit) m[idx[Number(hit[1])]!] = v[0] ?? res.error.message; }
      if (Object.keys(m).length) setRowErr(m); else setFormErr(res.error.message);
      toast(res.error.message, "error");
      return;
    }
    toast(`${res.data.docNo} saved · ${fmt(res.data.total, sym)}`);
    setRows([blank()]); setNarration(""); refresh(); router.refresh(); grid.focusCell(0, 0);
  };

  const cancel = async (id: number, docNo: string) => {
    if (!(await ask({ title: `Cancel ${docNo}?`, message: "The journal is reversed: every row stops counting in the books and on statements.", confirmLabel: "Cancel journal" }))) return;
    const res = await cancelJournal({ id });
    if (!res.ok) { toast(res.error.message, "error"); return; }
    toast(`${docNo} cancelled`); refresh(); router.refresh();
  };

  const cell = "h-[30px] w-full rounded-none border-0 bg-transparent px-2 text-[13px] focus:bg-white focus:outline focus:outline-2 focus:outline-brand/50";
  const pick = (i: number, side: "dr" | "cr") => (
    <TypeAheadCell<LedgerOption>
      value={rows[i]![side]?.name ?? ""} className={cell}
      placeholder={i === rows.length - 1 && side === "dr" ? "Type an account…" : ""}
      inputProps={{ ...gridCell(i, side === "dr" ? 0 : 1), "aria-label": `Row ${i + 1} ${side === "dr" ? "debit" : "credit"} account` }}
      search={searchLedgersAction} optionKey={(o) => o.key}
      renderOption={(o) => <div className="flex justify-between gap-2"><span className="truncate font-medium">{o.name}</span><span className="shrink-0 text-[11px] text-ink-soft">{o.sub}</span></div>}
      onPick={(o) => { patch(i, { [side]: o }); grid.focusCell(i, side === "dr" ? 1 : 2); }}
    />
  );

  return (
    <>
      {confirmDialog}
      <form onSubmit={save} data-hotkey-form className="contents">
        <EditorLayout backHref="/dashboard" title="Money" subtitle="Journal — move an amount from one account to another without cash (customer paid our supplier, write-offs, corrections, capital…)"
          hints={[["Enter", "Next cell"], ["Ctrl+Del", "Remove row"], ["Ctrl+S", "Save"]]}
          actions={<PostSalariesButton sym={sym} />}
          side={<>
            <SideSection title="Journal voucher">
              <div className="grid grid-cols-2 gap-2">
                <Field label="Date" required><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
                <Field label="Branch"><Select value={locationId} onChange={(e) => setLocationId(e.target.value)}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
              </div>
              <Field label="Narration"><Input value={narration} onChange={(e) => setNarration(e.target.value)} placeholder="Why — printed on the voucher" /></Field>
            </SideSection>
            <SideSection title="How it reads">
              <ul className="list-disc pl-4 text-[12px] leading-relaxed text-ink-soft">
                <li><b>Customer paid our supplier</b>: Dr the supplier, Cr the customer.</li>
                <li><b>Write off a small due</b>: Dr Discount Allowed, Cr the customer.</li>
                <li><b>Set off GST</b>: Dr Output CGST, Cr Input CGST.</li>
                <li>Cash / bank and expenses are not journalled — use Money › Receive / Pay and Expenses, so the cash book and expense reports show them.</li>
                <li>A customer who is also a supplier is listed per side.</li>
              </ul>
            </SideSection>
          </>}
          footer={<div className="flex flex-col gap-2">
            <div className="flex items-center justify-between"><span className="text-[12.5px] text-ink-soft">{live.length} {live.length === 1 ? "row" : "rows"} · Dr = Cr</span><span className="text-[18px] font-bold tabular-nums">{fmt(total, sym)}</span></div>
            <Button type="submit" disabled={saving || !live.length} hotkey="Ctrl+S" className="w-full justify-center">{saving ? "Saving…" : "Save journal"}</Button>
          </div>}
        >
          <MoneyTabs current="journal" />
          {formErr && <div className="mb-2"><Alert>{formErr}</Alert></div>}
          <div className="overflow-x-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
            <table ref={table} onKeyDown={grid.onKeyDown} className="dt min-w-[820px] [&_td]:!p-0 [&_td]:align-middle">
              <thead><tr><th className="w-8">#</th><th className="min-w-[230px]">Debit account (Dr)</th><th className="min-w-[230px]">Credit account (Cr)</th><th className="num w-[130px]">Amount</th><th>Narration</th><th className="w-8" /></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.key} className={rowErr[i] ? "bg-red-50" : undefined}>
                    <td className="!px-2 text-center text-[12px] text-ink-soft">{i + 1}</td>
                    <td>{pick(i, "dr")}{rowErr[i] && <div className="px-2 pb-1 text-[11.5px] text-red-700">{rowErr[i]}</div>}</td>
                    <td>{pick(i, "cr")}</td>
                    <td><input {...gridCell(i, 2)} value={r.amount} onChange={(e) => patch(i, { amount: e.target.value.replace(/[^\d.]/g, "") })} onFocus={(e) => e.currentTarget.select()} inputMode="decimal" className={`${cell} text-right tabular-nums`} aria-label={`Row ${i + 1} amount`} /></td>
                    <td><input {...gridCell(i, 3)} value={r.narration} onChange={(e) => patch(i, { narration: e.target.value })} className={cell} aria-label={`Row ${i + 1} narration`} /></td>
                    <td className="text-center">{filled(r) && <button type="button" tabIndex={-1} onClick={() => setRows((rs) => withTail(rs.filter((_, j) => j !== i)))} className="px-1.5 text-red-700" title="Remove row (Ctrl+Delete)">✕</button>}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={3} className="!px-2 py-1.5 text-right text-[12.5px] font-semibold">Total</td><td className="!px-2 text-right font-bold tabular-nums">{fmt(total, sym)}</td><td colSpan={2} /></tr></tfoot>
            </table>
          </div>

          <div className="mt-5">
            <div className="mb-1.5 flex items-baseline gap-2"><h2 className="text-[13.5px] font-semibold">Journals on {fmtDate(date, tz)}</h2></div>
            {entries == null ? <p className="text-[12.5px] text-ink-soft">Loading…</p> : !entries.length ? <p className="text-[12.5px] text-ink-soft">Nothing yet.</p> : (
              <div className="overflow-x-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
                <table className="dt">
                  <thead><tr><th>Voucher</th><th>Debit</th><th>Credit</th><th>Narration</th><th className="num">Amount</th><th /></tr></thead>
                  <tbody>
                    {entries.map((e, k) => {
                      const first = k === 0 || entries[k - 1]!.journalId !== e.journalId;
                      return (
                        <tr key={`${e.journalId}-${e.lineNo}`} className={e.cancelled ? "text-ink-soft line-through" : undefined}>
                          <td className="font-mono">{first ? e.docNo : ""}{first && e.cancelled && <> <Badge tone="red">cancelled</Badge></>}</td>
                          <td>{e.dr}</td><td>{e.cr}</td><td className="max-w-[260px] truncate">{e.narration ?? ""}</td>
                          <td className="num font-semibold">{fmt(e.amount, sym)}</td>
                          <td className="text-right">{first && canCancel && !e.cancelled && <button type="button" onClick={() => void cancel(e.journalId, e.docNo)} className="text-[12px] text-red-700 hover:underline">Cancel</button>}</td>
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

/** Receive · Pay · Journal switcher shared by the Money window screens. */
export function MoneyTabs({ current, onSwitch }: { current: "in" | "out" | "journal"; onSwitch?: (d: "in" | "out") => void }) {
  const cls = (on: boolean, tone: string) => `rounded px-4 py-1.5 text-[13px] font-semibold ${on ? `${tone} text-white` : "text-ink-soft hover:bg-zebra"}`;
  const tab = (d: "in" | "out", label: string, tone: string) => onSwitch
    ? <button key={d} type="button" role="tab" aria-selected={current === d} onClick={() => onSwitch(d)} className={cls(current === d, tone)}>{label}</button>
    : <Link key={d} href={`/money?tab=${d === "in" ? "receive" : "pay"}`} className={cls(current === d, tone)}>{label}</Link>;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <div role="tablist" className="inline-flex rounded-md border border-line bg-white p-0.5 shadow-[var(--shadow)]">
        {tab("in", "↓ Receive", "bg-accent")}
        {tab("out", "↑ Pay", "bg-red-600")}
        <Link href="/money?tab=journal" className={cls(current === "journal", "bg-indigo-600")}>⇄ Journal</Link>
      </div>
    </div>
  );
}
