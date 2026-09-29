import type { ReactNode } from "react";
import { Badge } from "@/components/ui";
import { fmt } from "@/components/documents/money";

/**
 * Cells for the payment-accounts grid (configs/index.ts is plain .ts): same list style as the documents — the account
 * with its bank details underneath, type with location underneath, current balance with the opening underneath.
 * The first cell sits inside the grid's edit link, so nothing here is a link.
 */
type Row = Record<string, unknown>;
const sym = (r: Row) => String(r.currencySymbol ?? "₹");

export const accountCell = (r: Row): ReactNode => {
  const sub = [r.bankName, r.accountNumber ? `A/C ${String(r.accountNumber)}` : null, r.upiId ? `UPI ${String(r.upiId)}` : null].filter(Boolean).join(" · ");
  return <><span className="font-medium">{String(r.name)}</span>{sub && <span className="block text-[11.5px] font-normal text-ink-soft">{sub}</span>}</>;
};

export const typeCell = (r: Row): ReactNode => (<>
  <div className="text-[12.5px]">{r.typeName ? String(r.typeName) : <span className="text-ink-soft">—</span>}</div>
  <div className="text-[11.5px] text-ink-soft">{r.locationName ? String(r.locationName) : "all locations"}</div>
</>);

export const balanceCell = (r: Row): ReactNode => {
  const b = Number(r.balance ?? 0);
  return (<div className="leading-tight">
    <div className={`whitespace-nowrap font-semibold tabular-nums ${b < 0 ? "text-red-700" : ""}`}>{fmt(b, sym(r))}</div>
    {Number(r.openingBalance ?? 0) !== 0 && <div className="whitespace-nowrap text-[10.5px] tabular-nums text-ink-soft">opening {fmt(Number(r.openingBalance), sym(r))}</div>}
  </div>);
};

export const statusCell = (r: Row): ReactNode => r.isClosed ? <Badge tone="red">closed</Badge> : <Badge tone="green">active</Badge>;
