import Link from "next/link";
import { can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { contactRentalsTx } from "@/lib/services/rental-desk";
import { Badge, Card } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { STATUS_LABEL, STATUS_TONE } from "./util";

/**
 * The contact page's "Rentals" section (server component): open rentals, deposits held, overdue and lifetime rent, and
 * the customer's latest rentals with period, items, status, amount, paid and due. Nothing when the Rental module is off,
 * the user may not see rentals, or the customer never rented.
 */
export async function CustomerRentals({ session, contactId }: { session: Session; contactId: number }) {
  if (!session.business?.enabledModules?.rental || (!can(session, "rental.view_all") && !can(session, "rental.view_own"))) return null;
  const r = await contactRentalsTx(await getDb(), session, contactId, 8);
  if (!r.count) return null;
  const sym = session.business.currencySymbol;
  const fig = (label: string, value: string | number, tone = "") => <div className="rounded-md border border-line-soft px-2 py-1"><div className="text-[11px] text-ink-soft">{label}</div><div className={`text-[14px] font-semibold tabular-nums ${tone}`}>{value}</div></div>;
  return (
    <Card>
      <div className="mb-1.5 flex items-baseline gap-2">
        <h2>Rentals</h2>
        <span className="text-[12px] text-ink-soft">{r.count} rental{r.count > 1 ? "s" : ""}</span>
        <span className="flex-1" />
        <Link href={`/rentals?tab=all&customer=${contactId}`} className="text-[12px] text-brand hover:underline">All</Link>
      </div>
      <div className="mb-2 grid grid-cols-2 gap-1.5">
        {fig("Open now", r.open)}
        {fig("Overdue", r.overdue, r.overdue ? "text-red-700" : "")}
        {fig("Deposits held", fmt(r.held, sym))}
        {fig("Lifetime rent", fmt(r.lifetime, sym))}
      </div>
      <ul className="flex flex-col divide-y divide-line-soft text-[12.5px]">
        {r.rows.map((x) => (
          <li key={x.id} className="flex items-start gap-2 py-1.5">
            <div className="min-w-0 flex-1">
              <Link href={`/rentals/${x.id}`} className="font-semibold text-accent hover:underline">{x.rentNo}</Link> <span className={x.overdue ? "font-semibold text-red-700" : "text-ink-soft"}>· {fmtDate(x.startAt)} → {fmtDate(x.endAt)}</span>
              <div className="truncate text-ink-soft">{x.items || "—"}</div>
            </div>
            <div className="text-right">
              <Badge tone={x.overdue ? "red" : STATUS_TONE[x.status] ?? "neutral"}>{x.overdue ? "overdue" : STATUS_LABEL[x.status] ?? x.status}</Badge>
              <div className="tabular-nums">{fmt(x.total, sym)}</div>
              {x.paid != null && <div className="text-[11.5px] tabular-nums text-ink-soft">paid {fmt(x.paid, sym)}{Number(x.due) > 0.005 ? <b className="text-accent-2"> · due {fmt(x.due!, sym)}</b> : null}</div>}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
