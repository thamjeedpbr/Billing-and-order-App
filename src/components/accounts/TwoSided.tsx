import type { ReactNode } from "react";
import { fmt } from "@/components/documents/money";
import { LedgerLink } from "./AccountsChrome";
import type { LedgerLine } from "@/lib/services/accounts-reports";

export type SideItem = { label: string; amount: string; ledgers?: LedgerLine[]; bold?: boolean; tone?: "green" | "red" };

/** Tally-style two-column statement (Dr | Cr, or Liabilities | Assets); group lines open into their ledgers. */
export function TwoSided({ leftTitle, rightTitle, left, right, leftTotal, rightTotal, sym, from, to, flipLeft, flipRight }: {
  leftTitle: string; rightTitle: string; left: SideItem[]; right: SideItem[]; leftTotal: string; rightTotal: string; sym: string;
  from?: string | null; to?: string | null; /** show ledger closings negated (credit-natured groups) */ flipLeft?: boolean; flipRight?: boolean;
}) {
  const col = (title: string, items: SideItem[], total: string, flip?: boolean): ReactNode => (
    <div className="flex min-w-0 flex-col">
      <div className="flex justify-between border-b border-line bg-zebra px-3 py-1.5 text-[11.5px] font-semibold uppercase tracking-wider text-ink-soft"><span>{title}</span><span>Amount</span></div>
      <div className="flex-1">
        {items.map((it) => (
          <details key={it.label} className="border-b border-line-soft" open={false}>
            <summary className={`flex cursor-pointer list-none justify-between px-3 py-1.5 text-[13px] ${it.bold ? "font-semibold" : ""} ${it.tone === "green" ? "text-accent" : it.tone === "red" ? "text-red-700" : ""}`}>
              <span>{it.ledgers?.length ? "▸ " : ""}{it.label}</span><span className="tabular-nums">{fmt(it.amount, sym)}</span>
            </summary>
            {it.ledgers?.length ? (
              <ul className="pb-1 text-[12.5px]">
                {it.ledgers.map((l) => (
                  <li key={l.key} className="flex justify-between py-0.5 pl-7 pr-3"><LedgerLink k={l.key} name={l.name} from={from} to={to} href={l.href} /><span className="tabular-nums text-ink-soft">{fmt(flip ? -Number(l.closing) : Number(l.closing), sym)}</span></li>
                ))}
              </ul>
            ) : null}
          </details>
        ))}
      </div>
      <div className="flex justify-between border-t-2 border-line px-3 py-1.5 text-[13.5px] font-bold"><span>Total</span><span className="tabular-nums">{fmt(total, sym)}</span></div>
    </div>
  );
  return (
    <div className="grid grid-cols-1 overflow-hidden rounded-md border border-line bg-white shadow-[var(--shadow)] md:grid-cols-2 md:divide-x md:divide-line">
      {col(leftTitle, left, leftTotal, flipLeft)}
      {col(rightTitle, right, rightTotal, flipRight)}
    </div>
  );
}
