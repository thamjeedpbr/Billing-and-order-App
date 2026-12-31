import Link from "next/link";
import type { Session } from "@/lib/auth/session";
import { moneyOnTheWay } from "@/lib/services/transfers";
import { Alert } from "@/components/ui";
import { fmt } from "@/components/documents/money";

/** Home: money another branch sent here, until someone confirms it arrived (docs/modules/payments.md §3e). */
export async function MoneyOnTheWay({ session }: { session: Session }) {
  const rows = await moneyOnTheWay(session);
  if (!rows.length) return null;
  return (
    <div className="mb-3 grid gap-2">{rows.map((r) => (
      <Alert key={r.branchId} tone="info">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <span><b className="font-semibold">{fmt(r.total, session.business!.currencySymbol)}</b> sent to {r.branch} is waiting to be confirmed.</span>
          <Link href={`/money/transfer?branch=${r.branchId}`} className="font-semibold underline max-sm:min-h-11 max-sm:content-center">Check and confirm</Link>
        </div>
      </Alert>))}
    </div>);
}
