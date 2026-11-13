import Link from "next/link";
import type { Session } from "@/lib/auth/session";
import { contactJobs, repairScope } from "@/lib/services/repair";
import { repairSettings, statusLabels } from "@/lib/services/repair-settings";
import { Card } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { RepairStatusPill, deviceName } from "./status";

/**
 * The contact page's small "Repairs" list (server component): this customer's latest jobs, each linking to the job.
 * Shown only when the Repair module is on and the user may see repair jobs; scoped like the repairs list.
 */
export async function CustomerRepairs({ session, contactId }: { session: Session; contactId: number }) {
  if (!session.business?.enabledModules?.repair || repairScope(session) === "none") return null;
  const r = await contactJobs(session, contactId, 8);
  if (!r.count) return null;
  const L = statusLabels(repairSettings(session.business.settings));
  const sym = session.business.currencySymbol;
  return (
    <Card>
      <div className="mb-1.5 flex items-baseline gap-2">
        <h2>Repairs</h2>
        <span className="text-[12px] text-ink-soft">{r.count} job{r.count > 1 ? "s" : ""}{r.open ? ` · ${r.open} in shop` : ""}</span>
        <span className="flex-1" />
        {r.count > r.rows.length && <Link href={`/repairs?customer=${contactId}`} className="text-[12px] text-brand hover:underline">All</Link>}
      </div>
      <ul className="flex flex-col divide-y divide-line-soft text-[12.5px]">
        {r.rows.map((j) => (
          <li key={j.id} className="flex items-center gap-2 py-1.5">
            <div className="min-w-0 flex-1">
              <Link href={`/repairs/${j.id}`} className="font-semibold text-accent hover:underline">{j.jobNo}</Link> <span className="text-ink-soft">· {fmtDate(j.createdAt)}</span>
              <div className="truncate text-ink-soft">{deviceName(j)}</div>
            </div>
            <div className="text-right">
              <RepairStatusPill status={j.status} labels={L} />
              {Number(j.due) > 0.005 ? <div className="font-semibold tabular-nums">{fmt(j.due, sym)} due</div> : Number(j.total) > 0 ? <div className="tabular-nums text-ink-soft">{fmt(j.total, sym)}</div> : null}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
