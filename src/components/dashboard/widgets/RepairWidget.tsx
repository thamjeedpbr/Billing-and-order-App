import Link from "next/link";
import { can, type Session } from "@/lib/auth/session";
import { Card } from "@/components/ui";
import { money } from "@/lib/format";
import { repairScope, repairWidgetData } from "@/lib/services/repair";
import { showPhone, waNumber } from "@/lib/phone-core";
import { businessCountry } from "@/lib/countries";

/**
 * Dashboard card "Repair" (modules/repair.md §Dashboard widgets): jobs in the shop, ready to deliver, overdue, today's
 * in / out, repair revenue this month and the ready list with phone numbers to call. An async server component — wrap it
 * in <Suspense>. Renders nothing when the module is off or the user sees no jobs; a technician sees only their jobs.
 */
// one figure on the card (module scope: a component made during render remounts every time)
const Tile = ({ label, value, hint, href, tone }: { label: string; value: string; hint?: string; href: string; tone?: "red" | "blue" }) => (
  <Link href={href} className="rounded-lg border border-line-soft p-2 hover:border-accent">
    <div className="text-[12px] text-ink-soft">{label}</div>
    <div className={`text-[18px] font-bold leading-tight ${tone === "red" ? "text-stop" : tone === "blue" ? "text-accent" : "text-ink"}`}>{value}</div>
    {hint && <div className="text-[12px] text-ink-soft">{hint}</div>}
  </Link>
);

export async function RepairWidget({ session }: { session: Session }) {
  if (!session.business?.enabledModules?.repair || repairScope(session) === "none") return null;
  const d = await repairWidgetData(session);
  const sym = session.business.currencySymbol;
  const reports = can(session, "repair.report.all") || can(session, "repair.report.own");
  return (
    <Card>
      <div className="gbox-title flex items-center justify-between gap-2">
        <span>Repair</span>
        <Link href={reports ? "/reports?find=Repairs" : "/repairs"} className="text-[13px] font-semibold normal-case tracking-normal text-accent hover:underline">{reports ? "Reports" : "Open"}</Link>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Tile label="Jobs in shop" value={String(d.inShop)} hint={`Today ${d.receivedToday} in · ${d.deliveredToday} out`} href="/repairs" />
        <Tile label="Ready" value={String(d.ready)} hint="To deliver" href="/repairs?tab=ready" tone={d.ready ? "blue" : undefined} />
        <Tile label="Overdue" value={String(d.overdue)} hint="Promised time passed" href="/repairs?tab=overdue" tone={d.overdue ? "red" : undefined} />
      </div>
      {can(session, "repair.view_all") && <div className="mt-2 text-[12.5px] text-ink-soft">Repair bills this month: <b className="text-ink">{money(d.monthRevenue, sym)}</b></div>}
      {d.readyList.length > 0 && (
        <ul className="mt-2 flex flex-col divide-y divide-line-soft text-[13px]">
          {d.readyList.map((r) => (
            <li key={r.id} className="flex items-center gap-2 py-1">
              <Link href={`/repairs/${r.id}`} className="font-semibold text-accent hover:underline">{r.jobNo}</Link>
              <span className="min-w-0 flex-1 truncate">{r.customer} · {[r.brand, r.model].filter(Boolean).join(" ") || "Device"}</span>
              {r.mobile && !/^[-0\s]*$/.test(r.mobile) && <>
                <a href={`tel:${r.mobile}`} className="text-ink-soft hover:underline">{showPhone(r.mobile, businessCountry(session.business))}</a>
                <a href={`https://wa.me/${waNumber(r.mobile, businessCountry(session.business))}`} target="_blank" rel="noopener" className="text-accent hover:underline">WhatsApp</a>
              </>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
