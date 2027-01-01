"use client";

import Link from "next/link";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { Badge, Button, Input, LinkButton } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { AccountStatementRow } from "@/lib/services/account-statement";

const DOC_HREF: Record<string, string> = {
  sale: "/sales/",
  sale_return: "/sales/",
  purchase: "/purchases/",
  purchase_return: "/purchases/",
  expense: "/expenses/",
};

/**
 * An account's statement, newest first, PAGE_SIZE entries at a time as you scroll (list-actions accountStatementPage);
 * each balance is as of that entry. Opening, closing and the in / out totals above the grid are the whole period's.
 */
export function AccountStatementView({
  initial,
  loadMore,
  opening,
  closing,
  totalIn,
  totalOut,
  sym,
  from,
  to,
  accountPath,
  printPath,
}: {
  initial: Page<AccountStatementRow>;
  loadMore: (page: number) => Promise<{ rows: AccountStatementRow[]; total: number }>;
  opening: string;
  closing: string;
  totalIn: string;
  totalOut: string;
  sym: string;
  from?: string;
  to?: string;
  accountPath: string;
  /** the print view of the whole statement (/print/account/[id]) */
  printPath: string;
}) {
  const tz = useTimeZone();
  const columns: Col<AccountStatementRow>[] = [
    { key: "txn", label: "Transaction", render: (r) => {
      const docLink = r.docId && r.docType && DOC_HREF[r.docType] ? `${DOC_HREF[r.docType]}${r.docId}` : null;
      const tone = r.tone === "advance" ? "blue" : r.tone === "in" ? "green" : "red";
      const no = r.docNos || r.ref || `#${r.id}`;
      return (<>
        <div className="flex flex-wrap items-center gap-1.5">
          {docLink ? <Link href={docLink} className="font-mono font-semibold text-brand hover:underline">{no}</Link> : <span className="font-mono font-semibold">{no}</span>}
          <Badge tone={tone}>{r.kind}</Badge>
        </div>
        <div className="whitespace-nowrap text-[11.5px] tabular-nums text-ink-soft">{fmtDate(r.at, tz)}{r.method && <> · {r.method}</>}</div>
      </>);
    } },
    { key: "party", label: "Party", className: "text-[12.5px]", render: (r) => (<>
      {r.contactId ? <Link href={`/contacts/${r.contactId}`} className="font-medium text-ink hover:text-brand hover:underline">{r.contactName}</Link> : <span className="text-ink-soft">{r.contactName || "—"}</span>}
      {r.detail && <div className="max-w-[320px] text-[11.5px] font-medium text-blue-700">{r.detail}</div>}
      {r.note && <div className="max-w-[280px] truncate text-[11.5px] text-ink-soft" title={r.note}>{r.note}</div>}
    </>) },
    { key: "amount", label: "Amount", align: "right", render: (r) => {
      const inflow = Number(r.inflow) > 0;
      return <span className={`whitespace-nowrap font-semibold tabular-nums ${inflow ? "text-accent" : "text-rose-700"}`}>{inflow ? `+${fmt(r.inflow, sym)}` : Number(r.outflow) > 0 ? `−${fmt(r.outflow, sym)}` : "—"}</span>;
    } },
    { key: "balance", label: "Balance", align: "right", render: (r) => <span className={`font-bold tabular-nums ${Number(r.balance) >= 0 ? "text-ink" : "text-rose-700"}`}>{fmt(r.balance, sym)}</span> },
  ];
  return (
    <div className="flex flex-col gap-4">
      {/* Date Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-white p-3 shadow-xs">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-semibold uppercase tracking-wider text-ink-soft">Statement Period</span>
          {(from || to) && (
            <Badge tone="neutral">
              {from ? fmtDate(from, tz) : "Start"} → {to ? fmtDate(to, tz) : "Now"}
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
          <form className="flex items-center gap-1.5 max-sm:grid max-sm:w-full max-sm:grid-cols-2" method="GET">
            <label className="flex items-center gap-1 text-[12px] text-ink-soft max-sm:flex-col max-sm:items-stretch">
              From
              <Input type="date" name="from" defaultValue={from || ""} className="!h-8 !w-36 text-[12px] max-sm:!h-11 max-sm:!w-full" />
            </label>
            <label className="flex items-center gap-1 text-[12px] text-ink-soft max-sm:flex-col max-sm:items-stretch">
              To
              <Input type="date" name="to" defaultValue={to || ""} className="!h-8 !w-36 text-[12px] max-sm:!h-11 max-sm:!w-full" />
            </label>
            <Button type="submit" variant="secondary" className="!h-8 text-[12px] max-sm:!h-10 max-sm:last:col-span-2">
              Filter
            </Button>
            {(from || to) && (
              <LinkButton href={accountPath} variant="ghost" className="!h-8 text-[12px]">
                Clear
              </LinkButton>
            )}
          </form>
          {/* the whole period on an A4 page (the grid here holds only the pages scrolled so far) */}
          <LinkButton href={`${printPath}${from || to ? `?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) })}` : ""}`} target="_blank" rel="noreferrer" variant="ghost" className="!h-8 text-[12px]">
            🖨️ Print
          </LinkButton>
        </div>
      </div>

      {/* Opening → closing for the period; the grid under it starts at the latest entry */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-canvas px-3 py-2 text-[13px]">
        <span className="text-ink-soft">
          Opening (as of {from ? fmtDate(from, tz) : "start"}) <b className="tabular-nums text-ink">{fmt(opening, sym)}</b>
          <span className="mx-2">·</span><span className="tabular-nums text-accent">+{fmt(totalIn, sym)} in</span>
          <span className="mx-1">·</span><span className="tabular-nums text-rose-700">−{fmt(totalOut, sym)} out</span>
        </span>
        <span className="font-semibold text-ink">
          Closing balance <span className={`text-[14px] font-extrabold tabular-nums ${Number(closing) >= 0 ? "text-ink" : "text-rose-700"}`}>{fmt(closing, sym)}</span>
        </span>
      </div>

      <InfiniteTable<AccountStatementRow>
        columns={columns} initial={initial} loadMore={loadMore} rowKey={(r) => r.id}
        empty={<div className="py-8 text-center text-ink-soft">No payment transactions recorded for this account in this period.</div>} />
    </div>
  );
}
