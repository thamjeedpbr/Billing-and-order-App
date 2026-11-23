import Link from "next/link";
import { AdminHeader, Box, DataLabel, Empty, Pill, Segments, Sub } from "@/components/admin/ui";
import { listDatabasesAdmin, type AdminDatabaseRow } from "@/lib/services/platform-overview";
import { SCHEMA_VERSION } from "@/lib/db/migrate";
import { LOG_SCHEMA_VERSION } from "@/lib/db/log-migrate";
import { getControlDb } from "@/lib/db/client";
import { logDatabaseRows, waitingLogLines } from "@/lib/services/log-databases";
import { limitDefaults, MB } from "@/lib/services/db-size";
import { SizeBar, fmtBytes } from "@/components/admin/SizeBar";
import { DefaultLimitsForm } from "@/components/admin/DefaultLimitsForm";
import { MainDatabaseSection } from "@/components/admin/MainDatabaseSection";
import { UpdateAllButton } from "@/components/admin/UpdateAllButton";
import { fmtDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

const LOG_PILL: Record<string, ["blue" | "soft" | "redsoft" | "grey", string]> = {
  ready: ["blue", "In use"], provisioning: ["soft", "Setting up"], failed: ["redsoft", "Set-up failed"], needs_attention: ["redsoft", "Needs an update"], stopped: ["grey", "Stopped"],
};
const TABS = [["all", "All"], ["nolog", "No log database"], ["attention", "Needs attention"], ["waiting", "Lines waiting"], ["full", "Getting full"], ["offline", "Offline only"]] as const;
type Tab = (typeof TABS)[number][0];

const mainBad = (r: AdminDatabaseRow) => r.main_kind === "cloud" && (r.main_status !== "ready" || (r.main_version ?? 0) < SCHEMA_VERSION);
const logBad = (r: AdminDatabaseRow) => !!r.log_status && r.log_status !== "stopped" && (r.log_status !== "ready" || (r.log_version ?? 0) < LOG_SCHEMA_VERSION);
/** behind this build (an update fixes it), not failed or being set up */
const mainBehind = (r: AdminDatabaseRow) => r.main_kind === "cloud" && r.main_status !== "provisioning" && ((r.main_version ?? 0) < SCHEMA_VERSION || r.main_status === "needs_attention");
const logBehind = (r: AdminDatabaseRow) => !!r.log_status && !["stopped", "provisioning"].includes(r.log_status) && ((r.log_version ?? 0) < LOG_SCHEMA_VERSION || r.log_status !== "ready");
const share = (bytes: number | null, mb: number | null | undefined) => (bytes != null && mb ? bytes / (mb * MB) : 0);
const fullish = (r: AdminDatabaseRow, mainDefault: number | null, logDefault: number | null) =>
  share(r.main_bytes, r.main_limit_mb ?? mainDefault) >= 0.8 || !!r.log_full || share(r.log_bytes, r.log_limit_mb ?? logDefault) >= 0.8;
const inTab = (r: AdminDatabaseRow, t: Tab, d: { main: number | null; log: number | null }) =>
  t === "all" ? true : t === "nolog" ? !r.log_status && r.main_kind !== "offline" : t === "offline" ? r.main_kind === "offline"
    : t === "full" ? fullish(r, d.main, d.log) : t === "waiting" ? (r.log_waiting ?? 0) > 0 || !!r.log_copying : mainBad(r) || logBad(r);

/** Super admin › Databases (docs/29 §7): where each business's data and system log are, and which need a hand. */
export default async function DatabasesPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams;
  const tab = (TABS.some(([k]) => k === sp.tab) ? sp.tab : "all") as Tab;
  const [all, logs, waiting, defaults] = await Promise.all([listDatabasesAdmin(), logDatabaseRows(), getControlDb().then(waitingLogLines), limitDefaults()]);
  const dd = { main: defaults.mainLimitMb, log: defaults.logLimitMb };
  const platform = logs.find((l) => Number(l.owner) === 0);
  const platformWaiting = waiting.find((w) => Number(w.owner) === 0)?.n ?? 0;
  const rows = all.filter((r) => inTab(r, tab, dd));
  const behind = all.filter(mainBehind).length + all.filter(logBehind).length
    + (platform && platform.status !== "stopped" && platform.status !== "provisioning" && (platform.schemaVersion < LOG_SCHEMA_VERSION || platform.status !== "ready") ? 1 : 0);
  return (
    <div className="flex flex-col gap-3.5">
      <AdminHeader title="Databases" subtitle="Each business has a main database (bills, stock, customers) and, if you set one up, a log database of its own for its system log."
        actions={behind > 0 ? <UpdateAllButton behind={behind} /> : undefined} />

      <Box pad><div className="pt-3"><DefaultLimitsForm d={defaults} /></div></Box>
      <Box pad>
        <div className="pt-3"><b className="text-[14.5px]">This server&apos;s main database</b>
          <p className="mt-0.5 text-[13px] text-ink-soft">Plans, logins, the platform — and every business that has no database of its own.</p></div>
        <MainDatabaseSection owner={0} canMove={false} />
      </Box>
      <Box pad>
        <div className="flex flex-wrap items-center gap-3 pt-3">
          <div className="min-w-0 flex-1">
            <b className="text-[14.5px]">Platform log</b>
            <p className="mt-0.5 text-[13px] text-ink-soft">
              What super admins and the platform did.{" "}
              {platform ? <>Kept in a log database on <span className="font-mono text-[12.5px]">{platform.host}</span>.</> : "Kept in this server's main database."}
              {platformWaiting > 0 && <span className="text-stop"> {platformWaiting} lines waiting.</span>}
            </p>
          </div>
          {platform && LOG_PILL[platform.status] && <Pill tone={LOG_PILL[platform.status]![0]}>{LOG_PILL[platform.status]![1]}</Pill>}
          <Link href="/admin/databases/platform-log" className="inline-flex h-[34px] items-center rounded-lg border border-line bg-white px-3 text-[13.5px] font-semibold hover:bg-zebra">Manage</Link>
        </div>
      </Box>

      <Segments active={tab} href={(k) => (k === "all" ? "/admin/databases" : `/admin/databases?tab=${k}`)} items={TABS.map(([k, label]) => ({ key: k, label, count: all.filter((r) => inTab(r, k, dd)).length }))} />
      <Box>
        {rows.length === 0 ? <Empty>{tab === "attention" ? "Nothing needs attention." : tab === "waiting" ? "No lines are waiting." : tab === "full" ? "No database is getting full." : "No business here."}</Empty> : (
          <div className="max-xl:overflow-x-auto">
            <table className="dt">
              <thead><tr><th>Business</th><th>Main database</th><th>Version</th><th>Size</th><th>Log database</th><th>Version</th><th>Log size</th><th>Last write</th><th>Last problem</th><th /></tr></thead>
              <tbody>{rows.map((r) => {
                const lp = r.log_status ? LOG_PILL[r.log_status] ?? (["grey", r.log_status] as const) : null;
                const problem = r.main_error ?? r.log_error;
                return (
                  <tr key={r.id}>
                    <td><Link href={`/admin/businesses/${r.id}?tab=data`} className="font-semibold text-brand hover:underline">{r.name}</Link>{!r.is_active && <Sub>Switched off</Sub>}</td>
                    <td><DataLabel kind={r.main_kind} status={r.main_status} host={r.main_host} /></td>
                    <td className={mainBad(r) ? "text-stop" : ""}>{r.main_kind === "cloud" ? `${r.main_version} of ${SCHEMA_VERSION}` : "—"}</td>
                    <td>{r.main_kind === "offline" ? "—" : <SizeBar bytes={r.main_bytes} limitMb={r.main_limit_mb ?? defaults.mainLimitMb} estimated={!!r.main_estimated} />}</td>
                    <td>
                      {r.main_kind === "offline" ? <span className="text-ink-soft">On its PCs</span>
                        : lp ? <><Pill tone={lp[0]}>{lp[1]}</Pill>{r.log_host && <span className="block truncate font-mono text-[12px] text-ink-soft">{r.log_host.replace(/:\d+$/, "")}</span>}
                          {(r.log_waiting ?? 0) > 0 && <span className="block text-[12px] font-semibold text-stop">{r.log_waiting!.toLocaleString("en-IN")} lines waiting</span>}
                          {r.log_copying && <span className="block text-[12px] text-ink-soft">Copying from the old one</span>}</>
                        : <span className="text-ink-soft">In the main database</span>}
                    </td>
                    <td className={logBad(r) ? "text-stop" : ""}>{r.log_status ? `${r.log_version} of ${LOG_SCHEMA_VERSION}` : "—"}</td>
                    <td>{r.main_kind === "offline" ? "—" : r.log_status
                      ? <>{<SizeBar bytes={r.log_bytes} limitMb={r.log_limit_mb ?? defaults.logLimitMb} />}{r.log_full && <Pill tone="red">Log full</Pill>}</>
                      : r.log_in_main_bytes != null ? <span className="text-[12.5px] text-ink-soft">{fmtBytes(r.log_in_main_bytes)} of the main</span> : "—"}</td>
                    <td className="whitespace-nowrap text-[12.5px]">{r.log_last_write ? fmtDateTime(r.log_last_write) : <span className="text-ink-soft">—</span>}</td>
                    <td className="max-w-[320px]">{problem ? <span className="line-clamp-2 text-[12.5px] text-stop" title={problem}>{problem}</span> : <span className="text-ink-soft">—</span>}</td>
                    <td><Link href={`/admin/businesses/${r.id}?tab=data`} className="text-[13px] font-medium text-accent hover:underline">Open</Link></td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
      </Box>
    </div>
  );
}
