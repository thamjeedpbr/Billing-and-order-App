import Link from "next/link";
import { requirePermission } from "@/lib/auth/session";
import { ensureHrDefaults } from "@/lib/services/hrm";
import { ensureEosDefaults, eosOwed } from "@/lib/services/settlement";
import { Card, EmptyState, LinkButton, PageHeader, Toolbar } from "@/components/ui";
import { FilterSheet } from "@/components/ui/phone";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { str } from "@/lib/list-params";
import { fmtDate, num2 } from "@/lib/format";
import { EOS_RULE_LABELS } from "@/lib/eos-calc";

/** docs/32 §9 — End of service owed: if everyone still working left on this day, what each would be owed. */
export default async function EosOwedPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("hrm.pay_details");
  await ensureHrDefaults(session);
  await ensureEosDefaults(session);
  const sp = await searchParams;
  const asOf = str(sp, "on", "");
  const r = await eosOwed(session, /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? asOf : undefined);
  const tz = session.business!.timeZone, sym = session.business!.currencySymbol;
  return (
    <div>
      <PageHeader title="End of service owed" desc={`If everyone still working left on ${fmtDate(r.day, tz)} · rule: ${EOS_RULE_LABELS[r.rule.rule]}`}
        actions={<><LinkButton href="/staff/settings/eos">Rule</LinkButton><LinkButton href="/staff/settlements">Final settlements</LinkButton></>} />
      <div className="mb-3 sm:hidden"><FilterSheet bar={`As on ${fmtDate(r.day, tz)}`} items={[{ k: "field", label: "As on", node: <input type="date" name="on" defaultValue={r.day} aria-label="As on" /> }]} /></div>
      <div className="max-sm:hidden"><Toolbar>
        <form className="flex items-center gap-2 text-[13px]" action="/staff/end-of-service">
          <label className="text-ink-soft" htmlFor="eos-on">As on</label>
          <input id="eos-on" type="date" name="on" defaultValue={r.day} className="h-8 rounded-md border border-line bg-white px-2 text-[13px]" />
          <button className="h-8 rounded-md border border-line bg-white px-3 font-semibold hover:bg-sel">Show</button>
        </form>
      </Toolbar></div>
      {r.rule.rule === "none" && <p className="mb-2 text-[13px] text-ink-soft">This business has no end-of-service rule — only leave not taken is shown. Pick a rule in HR settings › End of service.</p>}
      {r.rows.length === 0 ? (
        <EmptyState title="No one to show" hint="People appear here once their pay is set on their staff page." />
      ) : (
        <Card className="!p-0">
          <div className="overflow-x-auto"><table className="dt">
            <thead><tr><th>Staff member</th><th>Joined</th><th>Service</th><th className="text-right">Wage</th><th className="text-right">Leave days left</th><th className="text-right">Leave value</th><th className="text-right">If ended by us</th><th className="text-right">If they resign</th></tr></thead>
            <tbody>{r.rows.map((x) => (
              <tr key={x.userId}>
                <td><Link href={`/staff/${x.userId}`} className="font-medium hover:text-brand">{x.name}</Link>{x.designation && <div className="text-[11.5px] text-ink-soft">{x.designation}</div>}</td>
                <td>{x.joinedOn ? fmtDate(x.joinedOn, tz) : <span className="text-amber-800">no joining date</span>}</td>
                <td className="text-[12.5px]">{x.service ?? "—"}</td>
                <td className="text-right tabular-nums">{num2(x.wage)}</td>
                <td className="text-right tabular-nums">{x.leaveDays ? x.leaveDays : "—"}</td>
                <td className="text-right tabular-nums">{Number(x.leaveValue) ? num2(x.leaveValue) : "—"}</td>
                <td className="text-right tabular-nums" title={x.note ?? undefined}>{Number(x.ifEnded) ? num2(x.ifEnded) : <span className="text-ink-soft">—</span>}</td>
                <td className="text-right tabular-nums">{Number(x.ifResigned) ? num2(x.ifResigned) : <span className="text-ink-soft">—</span>}</td>
              </tr>
            ))}</tbody>
            <tfoot><tr className="bg-well font-semibold">
              <td colSpan={5} className="!pl-3">{r.rows.length} {r.rows.length === 1 ? "person" : "people"} · {sym}</td>
              <td className="text-right tabular-nums">{num2(r.totals.leaveValue)}</td><td className="text-right tabular-nums">{num2(r.totals.ifEnded)}</td><td className="text-right tabular-nums">{num2(r.totals.ifResigned)}</td>
            </tr></tfoot>
          </table></div>
        </Card>
      )}
      <p className="mt-2 text-[12px] text-ink-soft">Worked out with today&apos;s pay and the business&apos;s rule; not posted anywhere. Labour law changes — check the rule with your adviser.</p>
    </div>
  );
}
