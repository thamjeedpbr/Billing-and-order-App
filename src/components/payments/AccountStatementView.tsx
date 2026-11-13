"use client";

import Link from "next/link";
import { Badge, Button, Input, LinkButton } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { AccountStatementRow } from "@/lib/services/account-statement";
import { printPage } from "@/lib/desktop";

const DOC_HREF: Record<string, string> = {
  sale: "/sales/",
  sale_return: "/sales/",
  purchase: "/purchases/",
  purchase_return: "/purchases/",
  expense: "/expenses/",
};

export function AccountStatementView({
  rows,
  opening,
  closing,
  totalIn,
  totalOut,
  sym,
  from,
  to,
  accountPath,
}: {
  rows: AccountStatementRow[];
  opening: string;
  closing: string;
  totalIn: string;
  totalOut: string;
  sym: string;
  from?: string;
  to?: string;
  accountPath: string;
}) {
  const tz = useTimeZone();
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
        <div className="flex flex-wrap items-center gap-2">
          <form className="flex items-center gap-1.5" method="GET">
            <label className="flex items-center gap-1 text-[12px] text-ink-soft">
              From
              <Input type="date" name="from" defaultValue={from || ""} className="!h-8 !w-36 text-[12px]" />
            </label>
            <label className="flex items-center gap-1 text-[12px] text-ink-soft">
              To
              <Input type="date" name="to" defaultValue={to || ""} className="!h-8 !w-36 text-[12px]" />
            </label>
            <Button type="submit" variant="secondary" className="!h-8 text-[12px]">
              Filter
            </Button>
            {(from || to) && (
              <LinkButton href={accountPath} variant="ghost" className="!h-8 text-[12px]">
                Clear
              </LinkButton>
            )}
          </form>
          <Button
            type="button"
            variant="ghost"
            className="!h-8 text-[12px]"
            onClick={() => printPage()}
          >
            🖨️ Print
          </Button>
        </div>
      </div>

      {/* Transaction Table */}
      <div className="overflow-auto rounded-md border border-line bg-white shadow-xs">
        <table className="dt">
          <thead>
            <tr>
              <th>Transaction</th>
              <th>Party</th>
              <th className="num w-36">Amount</th>
              <th className="num w-36">Balance</th>
            </tr>
          </thead>
          <tbody>
            {/* Newest first: closing balance on top, then the latest entry … down to the opening balance. */}
            {/* Closing Balance Row */}
            <tr className="border-b-2 border-line bg-canvas font-semibold">
              <td colSpan={2} className="py-3 text-ink">
                Closing balance
                <div className="text-[11.5px] font-normal tabular-nums text-ink-soft">
                  <span className="text-accent">+{fmt(totalIn, sym)} in</span> · <span className="text-rose-700">−{fmt(totalOut, sym)} out</span>
                </div>
              </td>
              <td className="num py-3" />
              <td className={`num py-3 text-[14px] font-extrabold tabular-nums ${Number(closing) >= 0 ? "text-ink" : "text-rose-700"}`}>
                {fmt(closing, sym)}
              </td>
            </tr>

            {[...rows].reverse().map((r) => {
              const docLink = r.docId && r.docType && DOC_HREF[r.docType] ? `${DOC_HREF[r.docType]}${r.docId}` : null;
              const contactLink = r.contactId ? `/contacts/${r.contactId}` : null;
              const isPositive = Number(r.balance) >= 0;
              const inflow = Number(r.inflow) > 0;
              const tone = r.tone === "advance" ? "blue" : r.tone === "in" ? "green" : "red";
              const no = r.docNos || r.ref || `#${r.id}`;
              return (
                <tr key={r.id}>
                  <td>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {docLink ? <Link href={docLink} className="font-mono font-semibold text-brand hover:underline">{no}</Link> : <span className="font-mono font-semibold">{no}</span>}
                      <Badge tone={tone}>{r.kind}</Badge>
                    </div>
                    <div className="whitespace-nowrap text-[11.5px] tabular-nums text-ink-soft">{fmtDate(r.at, tz)}{r.method && <> · {r.method}</>}</div>
                  </td>
                  <td className="text-[12.5px]">
                    {contactLink ? <Link href={contactLink} className="font-medium text-ink hover:text-brand hover:underline">{r.contactName}</Link> : <span className="text-ink-soft">{r.contactName || "—"}</span>}
                    {r.detail && <div className="max-w-[320px] text-[11.5px] font-medium text-blue-700">{r.detail}</div>}
                    {r.note && <div className="max-w-[280px] truncate text-[11.5px] text-ink-soft" title={r.note}>{r.note}</div>}
                  </td>
                  <td className={`num whitespace-nowrap font-semibold tabular-nums ${inflow ? "text-accent" : "text-rose-700"}`}>
                    {inflow ? `+${fmt(r.inflow, sym)}` : Number(r.outflow) > 0 ? `−${fmt(r.outflow, sym)}` : "—"}
                  </td>
                  <td className={`num font-bold tabular-nums ${isPositive ? "text-ink" : "text-rose-700"}`}>
                    {fmt(r.balance, sym)}
                  </td>
                </tr>
              );
            })}

            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="py-8 text-center text-ink-soft">
                  No payment transactions recorded for this account in this period.
                </td>
              </tr>
            )}
            <tr className="bg-canvas/50">
              <td colSpan={3} className="font-semibold text-ink-soft italic">
                Opening balance (as of {from ? fmtDate(from, tz) : "start"})
              </td>
              <td className="num font-bold tabular-nums">{fmt(opening, sym)}</td>
            </tr>

          </tbody>
        </table>
      </div>
    </div>
  );
}
