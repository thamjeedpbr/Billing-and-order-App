"use client";

import Link from "next/link";
import { Badge, Button, Input, LinkButton } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import type { AccountStatementRow } from "@/lib/services/account-statement";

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
  return (
    <div className="flex flex-col gap-4">
      {/* Date Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-white p-3 shadow-xs">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-semibold uppercase tracking-wider text-ink-soft">Statement Period</span>
          {(from || to) && (
            <Badge tone="neutral">
              {from ? fmtDate(from) : "Start"} → {to ? fmtDate(to) : "Now"}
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
            onClick={() => window.print()}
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
              <th className="w-24">Date</th>
              <th className="w-28">Type</th>
              <th>Doc / Ref #</th>
              <th>Party</th>
              <th>Method</th>
              <th>Note</th>
              <th className="num w-28 text-emerald-700">Inflow (+)</th>
              <th className="num w-28 text-rose-700">Outflow (−)</th>
              <th className="num w-32 font-bold">Balance</th>
            </tr>
          </thead>
          <tbody>
            <tr className="bg-canvas/50">
              <td colSpan={6} className="font-semibold text-ink-soft italic">
                Opening balance (as of {from ? fmtDate(from) : "start"})
              </td>
              <td className="num">—</td>
              <td className="num">—</td>
              <td className="num font-bold">{fmt(opening, sym)}</td>
            </tr>

            {rows.map((r) => {
              const docLink = r.docId && r.docType && DOC_HREF[r.docType] ? `${DOC_HREF[r.docType]}${r.docId}` : null;
              const contactLink = r.contactId ? `/contacts/${r.contactId}` : null;
              const isPositive = Number(r.balance) >= 0;

              return (
                <tr key={r.id}>
                  <td className="whitespace-nowrap tabular-nums text-[12px] text-ink-soft">
                    {fmtDate(r.at)}
                  </td>
                  <td>
                    <Badge
                      tone={
                        r.kind.includes("Receipt") || r.kind.includes("In")
                          ? "green"
                          : r.kind.includes("Payment") || r.kind.includes("Out") || r.kind.includes("Expense")
                          ? "red"
                          : "neutral"
                      }
                    >
                      {r.kind}
                    </Badge>
                  </td>
                  <td className="text-[12.5px]">
                    {docLink ? (
                      <Link href={docLink} className="font-mono font-medium text-brand hover:underline">
                        {r.docNos || r.ref || `#${r.id}`}
                      </Link>
                    ) : (
                      <span className="font-mono">{r.docNos || r.ref || `#${r.id}`}</span>
                    )}
                  </td>
                  <td className="text-[12.5px]">
                    {contactLink ? (
                      <Link href={contactLink} className="font-medium text-ink hover:text-brand hover:underline">
                        {r.contactName}
                      </Link>
                    ) : (
                      <span className="text-ink-soft">{r.contactName || "—"}</span>
                    )}
                  </td>
                  <td className="text-[12px] text-ink-soft">{r.method || "—"}</td>
                  <td className="max-w-[200px] truncate text-[12px] text-ink-soft" title={r.note ?? ""}>
                    {r.note || "—"}
                  </td>
                  <td className="num font-medium text-emerald-700">
                    {r.inflow ? `+${fmt(r.inflow, sym)}` : ""}
                  </td>
                  <td className="num font-medium text-rose-700">
                    {r.outflow ? `−${fmt(r.outflow, sym)}` : ""}
                  </td>
                  <td className={`num font-bold tabular-nums ${isPositive ? "text-ink" : "text-rose-700"}`}>
                    {fmt(r.balance, sym)}
                  </td>
                </tr>
              );
            })}

            {rows.length === 0 && (
              <tr>
                <td colSpan={9} className="py-8 text-center text-ink-soft">
                  No payment transactions recorded for this account in this period.
                </td>
              </tr>
            )}

            {/* Closing Balance Row */}
            <tr className="border-t-2 border-line bg-canvas font-semibold">
              <td colSpan={6} className="py-3 text-ink">
                Closing balance
              </td>
              <td className="num py-3 font-bold text-emerald-700">
                {Number(totalIn) > 0 ? `+${fmt(totalIn, sym)}` : "—"}
              </td>
              <td className="num py-3 font-bold text-rose-700">
                {Number(totalOut) > 0 ? `−${fmt(totalOut, sym)}` : "—"}
              </td>
              <td className={`num py-3 text-[14px] font-extrabold ${Number(closing) >= 0 ? "text-ink" : "text-rose-700"}`}>
                {fmt(closing, sym)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
