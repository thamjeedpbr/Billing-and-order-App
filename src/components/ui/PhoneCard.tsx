import type { ReactNode } from "react";
import { CardRow, type RowAction } from "./RowActions";

/**
 * Phones: one row of a list as a card, the same shape on every list (Quikpair's lists, docs/24 §4):
 * name and amount · number, date and what is still due · a few small lines · status pills · the buttons on one line.
 * Give it to `InfiniteTable mobileCard`; the whole card opens the row.
 */
export function PhoneCard({ lead, name, no, amount, due, lines = [], note, pills, acts, more, struck }: {
  /** before the name: a tick to select the row */ lead?: ReactNode;
  name: ReactNode; /** number · date, under the name */ no?: ReactNode; amount?: ReactNode; /** "Due ₹500" under the amount; leave out when nothing is owed */ due?: ReactNode;
  /** small grey lines (device, IMEI, dates); empty ones are skipped */ lines?: ReactNode[]; /** a soft blue box: the problem of a repair */ note?: ReactNode;
  pills?: ReactNode; acts?: RowAction[]; more?: RowAction[]; /** cancelled: the amount is crossed out */ struck?: boolean;
}) {
  const shown = lines.filter(Boolean);
  return (
    <div className="flex cursor-pointer flex-col gap-2.5 rounded-2xl border border-line bg-white px-3.5 py-3 shadow-[var(--shadow)]">
      <div className="flex items-start gap-3">
        {lead}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[16px] font-semibold text-ink">{name}</div>
          {no && <div className="mt-0.5 truncate text-[13px] tabular-nums text-ink-soft">{no}</div>}
          {shown.map((l, i) => <div key={i} className="mt-0.5 truncate text-[13.5px] text-ink-soft">{l}</div>)}
        </div>
        {(amount || due) && (
          <div className="shrink-0 text-right tabular-nums">
            {amount && <div className={`text-[17px] font-bold tracking-tight ${struck ? "font-medium text-ink-soft line-through" : "text-ink"}`}>{amount}</div>}
            {due && <div className="mt-0.5 text-[13px] font-medium text-stop">{due}</div>}
          </div>
        )}
      </div>
      {note && <div className="-mt-0.5 line-clamp-2 self-start rounded-md bg-brand-soft px-2 py-1 text-[13px] leading-snug text-accent-2">{note}</div>}
      {pills && <div className="-mt-0.5 flex flex-wrap items-center gap-1.5">{pills}</div>}
      {acts && <CardRow items={acts} more={more} />}
    </div>
  );
}
