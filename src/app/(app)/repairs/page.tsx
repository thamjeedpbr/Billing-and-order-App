import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requireSession } from "@/lib/auth/session";
import { listJobs, repairScope, repairUsers } from "@/lib/services/repair";
import { repairSettings, statusLabels } from "@/lib/services/repair-settings";
import { TechFilter } from "@/components/repairs/TechFilter";
import { EmptyState, LinkButton, LinkTabs, PageHeader, Pager, SearchBox, Toolbar, Badge } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { linker, str } from "@/lib/list-params";
import { RepairStatusPill, deviceName } from "@/components/repairs/status";
import { LiveRefresh } from "@/components/sales-orders/LiveRefresh";
import { repairChannels } from "@/lib/services/repair-live";
import { displayTimeZone } from "@/lib/format";

/**
 * Repair jobs (modules/repair.md §6). Tabs with counts: In shop · Waiting for parts · Ready · Overdue · Delivered ·
 * Cancelled. Search (F3): job no, batch no, IMEI, customer name or mobile. URL params: tab · q · page.
 */
const TABS = [["open", "In shop"], ["waiting_parts", "Waiting for parts"], ["ready", "Ready"], ["overdue", "Overdue"], ["delivered", "Delivered"], ["cancelled", "Cancelled"]] as const;
const when = (v: string | null) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() }) : "—");
const day = (v: string) => new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: displayTimeZone() });

export default async function RepairsPage({ searchParams }: { searchParams: SP }) {
  const session = await requireSession();
  if (repairScope(session) === "none") notFound();
  const sp = await searchParams;
  const tab = str(sp, "tab", "open"), q = str(sp, "q"), page = Math.max(1, Number(str(sp, "page", "1")) || 1);
  const scope = repairScope(session);
  const tech = scope === "assigned" ? "" : str(sp, "tech"), warranty = str(sp, "warranty") === "1";
  const [list, users, channels] = await Promise.all([listJobs(session, { tab, q, page, tech, warranty }), scope === "assigned" ? Promise.resolve([]) : repairUsers(session), repairChannels(session)]);
  const link = linker("/repairs", { tab: list.tab, q, page, tech, warranty: warranty ? "1" : "" }, { tab: "open", page: 1 });
  const L = statusLabels(repairSettings(session.business!.settings));
  const sym = session.business!.currencySymbol;
  return (
    <div>
      {/* a job changing at one of these locations re-renders this page (services/repair-live.ts) */}
      <LiveRefresh topics={channels} />
      <PageHeader title="Repair jobs" subtitle="Devices in for repair — open one to add parts, mark it ready and deliver"
        actions={<>
          {can(session, "repair.board") && <LinkButton href="/repairs/board">Board</LinkButton>}
          {(can(session, "repair.report.all") || can(session, "repair.report.own")) && <LinkButton href="/repairs/reports">Reports</LinkButton>}
          {can(session, "repair.settings") && <LinkButton href="/settings/repair">Settings</LinkButton>}
          {can(session, "repair.create") && <LinkButton href="/repairs/new" variant="primary" hotkey="F2" data-hotkey="new"><Icon name="plus" className="h-4 w-4" />New job</LinkButton>}
        </>} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Job no, batch, IMEI, customer or mobile" className="w-96" hidden={{ tab: list.tab !== "open" ? list.tab : undefined, tech: tech || undefined, warranty: warranty ? "1" : undefined }} /></form>
        {scope !== "assigned" && <TechFilter value={tech} users={users} baseHref={link({ tech: "", page: 1 })} />}
        <LinkButton href={link({ warranty: warranty ? "" : "1", page: 1 })} variant={warranty ? "primary" : "ghost"}>Warranty jobs</LinkButton>
        {(q || tech || warranty) && <LinkButton href={link({ q: "", tech: "", warranty: "", page: 1 })} variant="ghost">Clear</LinkButton>}
        <LinkTabs label="Job status" value={list.tab} href={(v) => link({ tab: v, page: 1 })} tabs={TABS.map(([v, l]) => ({ value: v, label: `${l} (${list.counts[v] ?? 0})` }))} />
      </Toolbar>
      {!list.rows.length ? (
        <EmptyState title={q ? "No job matches" : "No jobs here"} hint={q ? "Try the job number, the IMEI or the customer's mobile." : "Press F2 to take a device in."} />
      ) : (
        <div className="overflow-auto rounded-[10px] border border-line bg-white">
          <table className="dt">
            <thead><tr><th className="w-32">Job</th><th className="w-20">Date</th><th>Customer</th><th>Device</th><th>Problem</th><th className="w-32">Technician</th><th className="w-36">Status</th><th className="w-32">Promised</th><th className="w-28 num">Total</th><th className="w-28 num">Due</th></tr></thead>
            <tbody>
              {list.rows.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/repairs/${r.id}`} className="font-semibold text-accent hover:underline">{r.jobNo}</Link>{r.batchNo && r.batchNo !== r.jobNo ? <div className="text-[11.5px] text-ink-soft">batch {r.batchNo}</div> : null}</td>
                  <td className="text-ink-soft">{day(r.createdAt)}</td>
                  <td><div className="font-medium">{r.customer}</div><div className="text-[12px] text-ink-soft">{r.isInternal ? "Refurbish" : r.mobile}</div></td>
                  <td>{deviceName(r)}{r.imei ? <div className="font-mono text-[11.5px] text-ink-soft">{r.imei}</div> : null}</td>
                  <td className="text-[13px]">{r.problems.join(", ") || "—"} {r.isWarranty && <Badge tone="blue">Warranty</Badge>}</td>
                  <td>{r.technician ?? <span className="text-ink-soft">—</span>}</td>
                  <td><RepairStatusPill status={r.status} labels={L} /></td>
                  <td className={r.overdue ? "font-semibold text-stop" : "text-ink-soft"}>{when(r.promisedAt)}</td>
                  <td className="num">{Number(r.total) ? fmt(r.total, sym) : "—"}</td>
                  <td className={`num ${Number(r.due) > 0.005 ? "font-semibold" : "text-ink-soft"}`}>{Number(r.due) > 0.005 ? fmt(r.due, sym) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager page={list.page} pages={list.pages} href={(p) => link({ page: p })} />
        </div>
      )}
    </div>
  );
}
