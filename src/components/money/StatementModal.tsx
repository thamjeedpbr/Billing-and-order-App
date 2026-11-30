"use client";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Modal } from "@/components/ui/Modal";
import { Button, Field, Input } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { TypeAheadCell } from "@/components/grid/TypeAheadCell";
import { LedgerTable } from "@/components/contacts/LedgerPanel";
import { StatementExport } from "@/components/contacts/ContactActions";
import { downloadCsv } from "@/components/contacts/ContactListActions";
import { partyStatement, searchStatementParties, type PartyStatement, type StatementOption } from "@/lib/services/money";

const KIND_LABEL: Record<StatementOption["kind"], string> = { customer: "Customer", supplier: "Supplier", expense: "Expense head", staff: "Staff", account: "Account", ledger: "Ledger" };
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** Same default period as the contact statement: from the 1st of last month to today. */
const defaultRange = () => { const n = new Date(); return { from: iso(new Date(n.getFullYear(), n.getMonth() - 1, 1)), to: iso(n) }; };

/** "Statement" button (dashboard chip, Money window header) → one modal for every kind of statement. */
export function StatementButton({ variant, className, children, sym }: { variant?: "chip" | "secondary"; className?: string; children?: ReactNode; sym?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {variant === "chip"
        ? <button type="button" onClick={() => setOpen(true)} className={className} title="Customer, supplier, expense, staff and bank statements">{children}</button>
        : <Button type="button" variant="secondary" onClick={() => setOpen(true)}>Statement</Button>}
      {/* portal: the button may sit inside another form (Money window) — Enter in the modal must not submit that */}
      {open && createPortal(<StatementModal onClose={() => setOpen(false)} sym={sym} />, document.body)}
    </>
  );
}

export function StatementModal({ onClose, sym = "₹" }: { onClose: () => void; sym?: string }) {
  const tz = useTimeZone();
  const [party, setParty] = useState<StatementOption | null>(null);
  const [{ from, to }, setRange] = useState(defaultRange);
  const [st, setSt] = useState<PartyStatement | null>(null);
  const [loading, setLoading] = useState(false);
  const [moreBusy, setMoreBusy] = useState(false);
  // the period the shown statement was asked for (the date boxes may have changed since)
  const [asked, setAsked] = useState<{ p: StatementOption; f: string; t: string } | null>(null);
  const ask = (x: { p: StatementOption; f: string; t: string }, extra: { page?: number; all?: boolean }) =>
    partyStatement({ kind: x.p.kind, id: x.p.id, key: x.p.key, from: x.f || null, to: x.t || null, ...extra });

  const view = async (p = party, f = from, t = to) => {
    if (!p) { toast("Pick whose statement", "error"); return; }
    setLoading(true);
    try { const x = { p, f, t }; setSt(await ask(x, { page: 1 })); setAsked(x); }
    catch { toast("Could not load the statement", "error"); }
    finally { setLoading(false); }
  };

  /** 100 more entries: older ones go before what is shown for a newest-first statement, after it otherwise */
  const more = async () => {
    if (!st || !asked || moreBusy) return;
    setMoreBusy(true);
    try {
      const next = await ask(asked, { page: st.page + 1 });
      const join = <T,>(a: T[], b: T[]) => (st.newestFirst ? [...b, ...a] : [...a, ...b]);
      setSt({ ...next, rows: join(st.rows, next.rows), ledger: next.ledger && st.ledger ? { ...next.ledger, rows: join(st.ledger.rows, next.ledger.rows) } : next.ledger });
    } catch { toast("Could not load more", "error"); } finally { setMoreBusy(false); }
  };
  /** everything in the period, for an export (the screen holds only the pages loaded so far) */
  const everything = async () => (st && asked && st.rows.length < st.total ? ask(asked, { all: true }) : st);

  const csv = async () => {
    const st = await everything().catch(() => null);
    if (!st) { toast("Could not export", "error"); return; }
    downloadCsv(`statement-${st.title.replace(/\W+/g, "-")}-${st.from ?? "start"}-to-${st.to ?? "today"}.csv`,
      ["Date", "Reference", "Particulars", st.debitLabel, st.creditLabel, st.balanceLabel],
      [["", "", "Opening", "", "", st.opening], ...st.rows.map((r) => [fmtDate(r.at, tz), r.ref, r.particulars, r.debit, r.credit, r.balance]), ["", "", "Closing", st.totalDebit, st.totalCredit, st.closing]]);
  };

  return (
    <Modal title="Statement" onClose={onClose} width="w-[1100px]">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[280px] flex-1">
          <Field label="Whose statement">
            <div className="relative">
              <TypeAheadCell<StatementOption>
                value={party ? party.name : ""}
                placeholder="Customer, supplier, expense head, staff or bank account…"
                className="h-[30px] w-full rounded-md border border-line bg-white px-2.5 text-[13px] focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                inputProps={{ autoFocus: true, "aria-label": "Whose statement" }}
                search={searchStatementParties}
                optionKey={(o) => o.key ?? `${o.kind}:${o.id}`}
                renderOption={(o) => <div className="flex justify-between gap-2"><span className="truncate font-medium">{o.name}</span><span className="shrink-0 text-[11px] text-ink-soft">{[KIND_LABEL[o.kind], o.sub].filter(Boolean).join(" · ")}</span></div>}
                onPick={(o) => { setParty(o); void view(o); }}
              />
              {party && <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded bg-zebra px-1 text-[10px] uppercase text-ink-soft">{KIND_LABEL[party.kind]}</span>}
            </div>
          </Field>
        </div>
        <Field label="From"><Input type="date" value={from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} className="!w-[150px]" /></Field>
        <Field label="To"><Input type="date" value={to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} className="!w-[150px]" /></Field>
        <Button type="button" onClick={() => void view()} disabled={loading || !party}>{loading ? "Loading…" : "View"}</Button>
      </div>

      {st && (
        <div className="mt-4">
          <div className="mb-2 flex flex-wrap items-center gap-3">
            <div>
              <div className="text-[15px] font-semibold">{st.title}</div>
              <div className="text-[12px] text-ink-soft">{[KIND_LABEL[st.kind], st.sub, `${st.from ? fmtDate(st.from, tz) : "Start"} – ${st.to ? fmtDate(st.to, tz) : "today"}`].filter(Boolean).join(" · ")}</div>
            </div>
            <div className="flex gap-4 text-[12.5px]">
              <span><span className="text-ink-soft">Opening</span> <b className="tabular-nums">{fmt(st.opening, sym)}</b></span>
              <span><span className="text-ink-soft">{st.debitLabel}</span> <b className="tabular-nums">{fmt(st.totalDebit, sym)}</b></span>
              {st.creditLabel && <span><span className="text-ink-soft">{st.creditLabel}</span> <b className="tabular-nums">{fmt(st.totalCredit, sym)}</b></span>}
              <span><span className="text-ink-soft">{st.balanceLabel}</span> <b className="tabular-nums">{fmt(st.closing, sym)}</b></span>
            </div>
            {st.ledger
              ? <StatementExport contactId={st.id} from={st.from} to={st.to} items={false} rows={st.ledger.rows} opening={st.ledger.opening} closing={st.ledger.closing} name={st.title} kind={st.ledger.side}
                  loadRows={st.rows.length < st.total ? async () => (await everything())?.ledger?.rows ?? st.ledger!.rows : undefined} />
              : <div className="ml-auto flex gap-1.5"><Button type="button" variant="ghost" onClick={() => void csv()}>Export CSV</Button></div>}
          </div>

          {st.ledger ? (
            <>
              {(() => {
                // only the latest entries loaded: the bottom line is the balance just before the oldest one shown
                const first = st.ledger.rows[0]; const partial = !!first && st.rows.length < st.total;
                const before = partial ? (Number(first.balance) - Number(first.debit || 0) + Number(first.credit || 0)).toFixed(2) : st.ledger.opening;
                return <LedgerTable rows={st.ledger.rows} opening={before} openingLabel={partial ? "Balance before these entries" : undefined} sym={sym} kind={st.ledger.side} />;
              })()}
              <MoreBar shown={st.rows.length} total={st.total} busy={moreBusy} onMore={more} older />
              <div className="mt-2 text-right"><Link href={`/contacts/${st.id}?as=${st.ledger.side}`} className="text-[12.5px] font-medium text-brand hover:underline" onClick={onClose}>Open full statement →</Link></div>
            </>
          ) : (
            <div className="max-h-[60vh] overflow-auto rounded-md border border-line bg-white">
              <table className="dt">
                <thead><tr><th>Date</th><th>Reference</th><th>Particulars</th><th className="num">{st.debitLabel}</th>{st.creditLabel && <th className="num">{st.creditLabel}</th>}<th className="num">{st.balanceLabel}</th></tr></thead>
                <tbody>
                  <tr><td colSpan={st.creditLabel ? 5 : 4} className="font-semibold">Opening</td><td className="num font-semibold">{fmt(st.opening, sym)}</td></tr>
                  {st.rows.map((r, i) => (
                    <tr key={i}>
                      <td className="tabular-nums">{fmtDate(r.at, tz)}</td>
                      <td className="font-mono">{r.href ? <Link href={r.href} className="text-brand hover:underline" onClick={onClose}>{r.ref ?? "—"}</Link> : r.ref ?? "—"}</td>
                      <td className="max-w-[420px] text-ink-soft">{r.particulars}</td>
                      <td className="num">{r.debit ? fmt(r.debit, sym) : ""}</td>
                      {st.creditLabel && <td className="num">{r.credit ? fmt(r.credit, sym) : ""}</td>}
                      <td className="num">{fmt(r.balance, sym)}</td>
                    </tr>
                  ))}
                  {!st.rows.length && <tr><td colSpan={6} className="py-4 text-center text-ink-soft">No entries in this period.</td></tr>}
                  {st.rows.length < st.total && <tr><td colSpan={6} className="!py-1"><MoreBar shown={st.rows.length} total={st.total} busy={moreBusy} onMore={more} /></td></tr>}
                  <tr className="font-semibold"><td colSpan={3}>Closing</td><td className="num">{fmt(st.totalDebit, sym)}</td>{st.creditLabel && <td className="num">{fmt(st.totalCredit, sym)}</td>}<td className="num">{fmt(st.closing, sym)}</td></tr>
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {!st && !loading && <p className="mt-6 text-center text-[12.5px] text-ink-soft"><Icon name="chart" className="mr-1 inline h-4 w-4" />Pick a customer, supplier, expense head, staff member or bank account.</p>}
    </Modal>
  );
}

/** "Showing 100 of 2,440 · Load 100 more" under a statement that came a page at a time. */
function MoreBar({ shown, total, busy, onMore, older }: { shown: number; total: number; busy: boolean; onMore: () => void; older?: boolean }) {
  if (shown >= total) return null;
  return (
    <div className="mt-1.5 flex items-center justify-center gap-3 text-[12.5px] text-ink-soft">
      <span>Showing {shown.toLocaleString("en-IN")} of {total.toLocaleString("en-IN")} entries{older ? ", latest first" : ""}</span>
      <Button type="button" variant="secondary" disabled={busy} onClick={onMore}>{busy ? "Loading…" : `Load ${Math.min(100, total - shown)} ${older ? "older" : "more"}`}</Button>
    </div>
  );
}
