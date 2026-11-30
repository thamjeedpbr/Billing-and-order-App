"use client";
import Link from "next/link";
import { useMemo } from "react";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import { useTimeZone } from "@/components/phone/CountryContext";
import { fmtDate } from "@/lib/format";
import type { StatementLine } from "@/lib/services/gl";
import { DrCr } from "./AccountsChrome";

const DOC_HREF: Record<string, string> = { sale: "/sales/", sale_return: "/sales/", purchase: "/purchases/", purchase_return: "/purchases/", expense: "/expenses/" };
const hrefOf = (l: StatementLine) => (l.docType && l.srcId != null && DOC_HREF[l.docType] ? `${DOC_HREF[l.docType]}${l.srcId}` : null);

/** A ledger's entries, 100 at a time as you scroll (list-actions ledgerLinesPage); each balance runs on from the page before. */
export function LedgerLines({ initial, loadMore, sym }: { initial: Page<StatementLine>; loadMore: (page: number) => Promise<{ rows: StatementLine[]; total: number }>; sym: string }) {
  const tz = useTimeZone();
  const columns: Col<StatementLine>[] = [
    { key: "at", label: "Date", className: "tabular-nums", render: (l) => (l.src === "open" ? "—" : fmtDate(l.at, tz)) },
    { key: "ref", label: "Voucher", className: "font-mono", render: (l) => { const h = hrefOf(l); return h ? <Link href={h} className="text-brand hover:underline">{l.ref}</Link> : l.ref ?? "—"; } },
    { key: "note", label: "Particulars", className: "max-w-[420px] text-ink-soft", render: (l) => l.note },
    { key: "debit", label: "Debit", align: "right", render: (l) => (l.debit ? fmt(l.debit, sym) : "") },
    { key: "credit", label: "Credit", align: "right", render: (l) => (l.credit ? fmt(l.credit, sym) : "") },
    { key: "balance", label: "Balance", align: "right", render: (l) => <DrCr v={l.balance} sym={sym} /> },
  ];
  // the row's place in the window is its identity: two entries can share date, voucher and amount
  // (memoised: a new `initial` object would reset the grid's loaded pages)
  const keyed = useMemo<Page<StatementLine & { n: number }>>(() => ({ ...initial, rows: initial.rows.map((r, i) => ({ ...r, n: i })) }), [initial]);
  return (
    <InfiniteTable<StatementLine & { n: number }>
      columns={columns as Col<StatementLine & { n: number }>[]} initial={keyed}
      loadMore={async (p) => { const r = await loadMore(p); return { rows: r.rows.map((x, i) => ({ ...x, n: (p - 1) * initial.pageSize + i })), total: r.total }; }}
      rowKey={(r) => r.n} empty={<div className="py-6 text-center text-ink-soft">No entries in this period.</div>} />
  );
}
