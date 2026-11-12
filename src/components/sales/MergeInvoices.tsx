"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { mergeSales, saleMergeCandidates, type MergeCandidate } from "@/lib/services/sale-merge";
import { fmt } from "@/components/documents/money";
import { Badge, Button } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";

export function MergeInvoicesButton({ id, sym }: { id: number; sym: string }) {
  const [open, setOpen] = useState(false); const router = useRouter();
  return (<>
    <Button variant="secondary" onClick={() => setOpen(true)}>Merge invoices</Button>
    {open && <MergeInvoicesDialog id={id} sym={sym} onClose={() => setOpen(false)} onDone={() => { setOpen(false); router.refresh(); }} />}
  </>);
}

type Info = NonNullable<Awaited<ReturnType<typeof saleMergeCandidates>>>;
/**
 * Pick the customer's other invoices to fold into this one. Same-day invoices are listed by default; other days are
 * behind a toggle and need an explicit "merge anyway" (their sales move to this invoice's date in the reports).
 */
export function MergeInvoicesDialog({ id, sym, onClose, onDone }: { id: number; sym: string; onClose: () => void; onDone: () => void }) {
  const tz = useTimeZone();
  const [info, setInfo] = useState<Info | null | undefined>(undefined);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [showOther, setShowOther] = useState(false);
  const [okDates, setOkDates] = useState(false);
  const [pending, start] = useTransition();
  useEffect(() => {
    let live = true;
    saleMergeCandidates(id).then((i) => {
      if (!live) return;
      setInfo(i);
      // Same-day invoices that can be merged start ticked — that is the usual case (several orders, one day).
      if (i) setPicked(new Set(i.rows.filter((r) => r.sameDay && !r.blocked).map((r) => r.id)));
    }, () => live && setInfo(null));
    return () => { live = false; };
  }, [id]);
  const rows = useMemo(() => (info?.rows ?? []).filter((r) => r.sameDay || showOther || picked.has(r.id)), [info, showOther, picked]);
  const chosen = (info?.rows ?? []).filter((r) => picked.has(r.id));
  const otherDay = chosen.filter((r) => !r.sameDay);
  const otherMonth = chosen.some((r) => r.day.slice(0, 7) !== info?.target.day.slice(0, 7));
  const total = chosen.reduce((a, r) => a + Number(r.grandTotal), 0), paid = chosen.reduce((a, r) => a + Number(r.paidTotal), 0);
  const toggle = (r: MergeCandidate) => setPicked((p) => { const n = new Set(p); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; });
  const hiddenOther = (info?.rows ?? []).filter((r) => !r.sameDay).length;

  return (
    <Modal title={`Merge into ${info?.target.docNo ?? "this invoice"}`} onClose={onClose} width="w-[680px]">
      {info === undefined ? <p className="py-6 text-center text-[13px] text-ink-soft">Loading…</p>
        : info === null ? <p className="py-6 text-center text-[13px] text-red-700">Invoice not found.</p>
        : info.target.blocked ? <p className="py-6 text-center text-[13px] text-red-700">{info.target.blocked}</p>
        : (
        <div className="flex flex-col gap-3">
          <p className="text-[13px]">
            The items and payments of the invoices you pick move onto <b>{info.target.docNo}</b> ({info.target.customer}, {info.target.day}). Each item stays its own line — nothing is re-weighed or re-priced,
            and stock is not touched. The picked invoices are marked <b>cancelled — merged</b>; their numbers stay in the register.
          </p>
          {rows.length === 0 ? (
            <p className="rounded-md border border-dashed border-line py-5 text-center text-[13px] text-ink-soft">No other invoices for {info.target.customer} on {info.target.day}.</p>
          ) : (
            <div className="max-h-[320px] overflow-auto rounded-md border border-line">
              <table className="dt">
                <thead><tr><th className="w-8" /><th>Invoice</th><th>Date</th><th>Items</th><th className="num">Total</th><th className="num">Paid</th></tr></thead>
                <tbody>{rows.map((r) => (
                  <tr key={r.id} className={r.blocked ? "opacity-60" : "cursor-pointer"} onClick={() => !r.blocked && toggle(r)}>
                    <td><input type="checkbox" checked={picked.has(r.id)} disabled={!!r.blocked} onChange={() => toggle(r)} onClick={(e) => e.stopPropagation()} aria-label={`Merge ${r.docNo}`} /></td>
                    <td className="font-mono font-semibold">{r.docNo}{r.blocked && <div className="font-sans text-[11px] font-normal text-red-700">{r.blocked}</div>}</td>
                    <td className="tabular-nums">{fmtDateTime(r.docDate, tz)}{!r.sameDay && <> <Badge tone="amber">other day</Badge></>}</td>
                    <td className="max-w-[200px] truncate text-ink-soft" title={r.items ?? ""}>{r.items ?? `${r.lineCount} items`}</td>
                    <td className="num font-semibold">{fmt(r.grandTotal, sym)}</td>
                    <td className="num">{fmt(r.paidTotal, sym)}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          )}
          {hiddenOther > 0 && (
            <label className="flex items-center gap-2 text-[12.5px] text-ink-soft">
              <input type="checkbox" checked={showOther} onChange={(e) => setShowOther(e.target.checked)} /> Show {hiddenOther} invoice{hiddenOther > 1 ? "s" : ""} from other days
            </label>
          )}
          {otherDay.length > 0 && (
            <div className="rounded-md border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[12.5px] text-accent-2">
              <b>{otherDay.map((r) => r.docNo).join(", ")}</b> {otherDay.length > 1 ? "were" : "was"} billed on another day. After merging, {otherDay.length > 1 ? "their" : "its"} sales count on <b>{info.target.day}</b> in the sales,
              day book and profit reports{otherMonth ? <> — and in <b>that month&apos;s tax (GST) return</b>, which may already be filed</> : null}. Stock history keeps the real dates.
              <label className="mt-1.5 flex items-center gap-2 font-semibold">
                <input type="checkbox" checked={okDates} onChange={(e) => setOkDates(e.target.checked)} /> Merge anyway
              </label>
            </div>
          )}
          {chosen.length > 0 && (
            <p className="text-[12.5px] text-ink-soft">Adds {chosen.length} invoice{chosen.length > 1 ? "s" : ""}: {fmt(total, sym)} billed, {fmt(paid, sym)} paid.</p>
          )}
          <div className="flex justify-end gap-1.5">
            <Button type="button" variant="secondary" onClick={onClose}>Back</Button>
            <Button type="button" variant="primary" disabled={pending || !chosen.length || (otherDay.length > 0 && !okDates)} onClick={() => start(async () => {
              const r = await mergeSales({ id, sourceIds: chosen.map((c) => c.id), allowOtherDates: otherDay.length > 0 && okDates });
              if (r.ok) { toast(`Merged ${r.data.merged} invoice${r.data.merged > 1 ? "s" : ""} into ${r.data.docNo} — total ${fmt(r.data.grandTotal, sym)}`); onDone(); }
              else toast(r.error.message, "error");
            })}>{pending ? "Merging…" : `Merge ${chosen.length || ""} into ${info.target.docNo}`}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

export type MergePick = { id: number; docNo: string | null; docDate: Date | string; grandTotal: string; paidTotal: string; customer: string | null };
const dayOf = (d: Date | string) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };

/**
 * Merge the invoices ticked on the sales list: choose which one is kept (its number, date and customer stay — the
 * oldest by default), confirm other-day invoices. The server re-checks every rule (mergeSalesTx).
 */
export function MergeSelectedDialog({ picks, sym, onClose, onDone }: { picks: MergePick[]; sym: string; onClose: () => void; onDone: () => void }) {
  const tz = useTimeZone();
  const sorted = useMemo(() => [...picks].sort((a, b) => +new Date(a.docDate) - +new Date(b.docDate) || a.id - b.id), [picks]);
  const [keep, setKeep] = useState(sorted[0]!.id);
  const [okDates, setOkDates] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const target = sorted.find((p) => p.id === keep)!;
  const others = sorted.filter((p) => p.id !== keep);
  const otherDay = others.filter((p) => dayOf(p.docDate) !== dayOf(target.docDate));
  const otherMonth = otherDay.some((p) => dayOf(p.docDate).slice(0, 7) !== dayOf(target.docDate).slice(0, 7));
  const total = sorted.reduce((a, p) => a + Number(p.grandTotal), 0), paid = sorted.reduce((a, p) => a + Number(p.paidTotal), 0);
  return (
    <Modal title={`Merge ${sorted.length} invoices`} onClose={onClose} width="w-[620px]">
      <div className="flex flex-col gap-3">
        <p className="text-[12.5px] text-ink-soft">
          All items and payments go onto the invoice you keep; the others are cancelled as <i>&ldquo;Merged into …&rdquo;</i> (their numbers stay in the register). {target.customer}&apos;s balance does not change. This can&apos;t be undone.
        </p>
        <div className="overflow-hidden rounded-md border border-line">
          <table className="dt">
            <thead><tr><th className="w-16">Keep</th><th>Invoice</th><th>Date</th><th className="num">Total</th><th className="num">Paid</th></tr></thead>
            <tbody>
              {sorted.map((p) => (
                <tr key={p.id} data-selected={p.id === keep} className="cursor-pointer" onClick={() => { setKeep(p.id); setOkDates(false); setError(null); }}>
                  <td><input type="radio" name="keep" checked={p.id === keep} onChange={() => setKeep(p.id)} aria-label={`Keep ${p.docNo}`} className="accent-[var(--brand)]" /></td>
                  <td className="font-mono font-semibold">{p.docNo ?? `#${p.id}`}{p.id === keep && <span className="ml-2 font-sans"><Badge tone="blue">kept</Badge></span>}</td>
                  <td className="tabular-nums">{fmtDateTime(p.docDate, tz)}{p.id !== keep && dayOf(p.docDate) !== dayOf(target.docDate) && <> <Badge tone="amber">other day</Badge></>}</td>
                  <td className="num">{fmt(p.grandTotal, sym)}</td>
                  <td className="num">{fmt(p.paidTotal, sym)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td colSpan={3} className="border-t border-line px-2.5 py-1.5 text-right text-[12px] font-semibold">Merged invoice</td><td className="num border-t border-line px-2.5 py-1.5 font-semibold">{fmt(total, sym)}</td><td className="num border-t border-line px-2.5 py-1.5 font-semibold">{fmt(paid, sym)}</td></tr></tfoot>
          </table>
        </div>
        {otherDay.length > 0 && (
          <div className="rounded-md border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[12.5px] text-accent-2">
            <b>{otherDay.map((r) => r.docNo).join(", ")}</b> {otherDay.length > 1 ? "were" : "was"} billed on another day. After merging, {otherDay.length > 1 ? "their" : "its"} sales count on the kept invoice&apos;s date in the sales,
            day book and profit reports{otherMonth ? <> — and in <b>that month&apos;s tax (GST) return</b>, which may already be filed</> : null}. Stock history keeps the real dates.
            <label className="mt-1.5 flex items-center gap-2 font-semibold"><input type="checkbox" checked={okDates} onChange={(e) => setOkDates(e.target.checked)} /> Merge anyway</label>
          </div>
        )}
        {error && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] text-red-800">{error}</div>}
        <div className="flex justify-end gap-1.5">
          <Button type="button" variant="secondary" onClick={onClose}>Back</Button>
          <Button type="button" variant="primary" disabled={pending || (otherDay.length > 0 && !okDates)} onClick={() => start(async () => {
            setError(null);
            const r = await mergeSales({ id: keep, sourceIds: others.map((o) => o.id), allowOtherDates: otherDay.length > 0 && okDates });
            if (r.ok) { toast(`Merged ${r.data.merged} invoice${r.data.merged > 1 ? "s" : ""} into ${r.data.docNo} — total ${fmt(r.data.grandTotal, sym)}`); onDone(); }
            else setError(r.error.message);
          })}>{pending ? "Merging…" : `Merge into ${target.docNo ?? `#${target.id}`}`}</Button>
        </div>
      </div>
    </Modal>
  );
}
