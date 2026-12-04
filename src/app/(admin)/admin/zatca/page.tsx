import Link from "next/link";
import { AdminHeader, Box, Empty, Pill, Segments, Sub } from "@/components/admin/ui";
import { platformScore, QUEUE_STALE_HOURS, zatcaPlatformOverview, type PlatformZatcaRow } from "@/lib/services/zatca-watch";
import { fmtDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

type SP = Promise<Record<string, string | string[] | undefined>>;
const stale = (r: PlatformZatcaRow) => r.live > 0 && (!r.last_tick || Date.now() - new Date(r.last_tick).getTime() > QUEUE_STALE_HOURS * 3_600_000);
const attention = (r: PlatformZatcaRow) => platformScore(r) > 1 || stale(r);
const FILTERS = [
  { key: "attention", label: "Needs attention", test: attention },
  { key: "all", label: "All", test: () => true },
] as const;

/** Super admin › ZATCA (docs/36 M6, docs/mockups/zatca-phase-d.html §4): every Saudi business's devices and bills, worst first. */
export default async function ZatcaAdminPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const { rows, unreadable } = await zatcaPlatformOverview();
  const f = FILTERS.find((x) => x.key === sp.show) ?? (rows.some(attention) ? FILTERS[0] : FILTERS[1]);
  const shown = rows.filter(f.test);
  return (
    <div className="flex flex-col gap-3.5">
      <AdminHeader title="ZATCA" subtitle="Saudi e-invoicing across every business — failing devices, bills near the 24-hour limit, rejections, certificates and the background run." />
      {unreadable.length > 0 && <p className="rounded-lg border border-[#F0C9C9] bg-stop-soft px-3.5 py-2 text-[13px] text-stop">Could not read {unreadable.length} business database{unreadable.length === 1 ? "" : "s"} (#{unreadable.join(", #")}) — see Databases.</p>}
      <Box title={<>Businesses<span className="ml-auto"><Segments active={f.key} href={(k) => `/admin/zatca?show=${k}`}
        items={FILTERS.map((x) => ({ key: x.key, label: x.label, count: rows.filter(x.test).length }))} /></span></>}>
        {shown.length === 0 ? <Empty>{rows.length ? "Nothing needs attention." : "No business has a ZATCA device set up yet."}</Empty> : (
          <div className="overflow-x-auto">
            <table className="dt">
              <thead><tr><th>Business</th><th>Devices</th><th>Failing</th><th>Waiting</th><th>Past 24 h</th><th>Rejected (30 days)</th><th>Certificates</th><th>Background run</th></tr></thead>
              <tbody>{shown.map((r) => (
                <tr key={r.business_id}>
                  <td><Link href={`/admin/businesses/${r.business_id}`} className="font-semibold text-brand hover:underline">{r.name}</Link><Sub>#{r.business_id}</Sub></td>
                  <td>{r.live} live{r.devices > r.live ? <Sub>{r.devices - r.live} test</Sub> : null}</td>
                  <td>{r.failing ? <Pill tone="red">{r.failing}</Pill> : "0"}</td>
                  <td>{r.waiting}{r.oldest_hours != null && <Sub>oldest {r.oldest_hours < 1 ? "< 1" : Math.floor(r.oldest_hours)} h</Sub>}</td>
                  <td>{r.late ? <Pill tone="redsoft">{r.late}</Pill> : "0"}</td>
                  <td>{r.rejected30 ? <Pill tone="redsoft">{r.rejected30}</Pill> : "0"}</td>
                  <td>{r.certs.length ? r.certs.map((c) => <Sub key={c.device} red={c.days <= 7}>{c.device} · {c.days < 0 ? "ran out" : `${c.days} days`}</Sub>) : <span className="text-ink-soft">—</span>}</td>
                  <td className="whitespace-nowrap">{r.last_tick ? fmtDateTime(r.last_tick) : "never"}{stale(r) && <Sub red>stopped</Sub>}{r.queue_failed ? <Sub red>{r.queue_failed} sends given up (7 days)</Sub> : null}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Box>
    </div>
  );
}
