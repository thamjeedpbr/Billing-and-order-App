import Link from "next/link";
import { LinkButton } from "@/components/ui";
import { AdminHeader, Box, DataLabel, Empty, Segments, StatusPill, Sub } from "@/components/admin/ui";
import { LoginAsOwner } from "@/components/admin/LoginAsOwner";
import { inTab, listBusinessesAdmin, STATUS_TABS, type StatusTab } from "@/lib/services/platform-overview";
import { companyCapacity, listPlans } from "@/lib/services/platform";
import { days, priceLabel } from "@/lib/platform/admin-format";
import { fmtDateShort } from "@/lib/format";

export const dynamic = "force-dynamic";

type Params = { q?: string; status?: string; plan?: string; data?: string };
const DATA_OPTS = [["", "Data: all"], ["cloud", "Own database"], ["main", "Main database"], ["offline", "Offline (PCs)"]] as const;

export default async function BusinessesPage({ searchParams }: { searchParams: Promise<Params> }) {
  const sp = await searchParams;
  const [all, cap, plans] = await Promise.all([listBusinessesAdmin(), companyCapacity(), listPlans()]);
  const status = (STATUS_TABS.some(([k]) => k === sp.status) ? sp.status : "all") as StatusTab;
  const q = sp.q?.trim().toLowerCase() ?? "";
  // search, plan and data first; the status tabs count what is left, so the numbers match the rows
  const base = all.filter((r) =>
    (!q || [r.name, r.owner, r.subdomain, String(r.id)].some((v) => v?.toLowerCase().includes(q)))
    && (!sp.plan || String(r.plan_id) === sp.plan)
    && (!sp.data || (sp.data === "main" ? !r.data_kind : r.data_kind === sp.data)));
  const rows = base.filter((r) => inTab(r, status));
  const href = (patch: Partial<Params>) => {
    const u = new URLSearchParams(Object.entries({ ...sp, ...patch }).filter(([, v]) => v) as [string, string][]);
    if (u.get("status") === "all") u.delete("status");
    const s = u.toString(); return `/admin/businesses${s ? `?${s}` : ""}`;
  };
  const limitNote = cap.max == null ? "" : ` · ${cap.used} of ${cap.max} companies allowed`;
  return (
    <div>
      <AdminHeader title="Businesses" subtitle={`Every customer, its plan, how far it has paid and where its data is${limitNote}`}
        actions={<>
          <a className="inline-flex h-[38px] items-center rounded-lg border border-line bg-white px-3.5 text-[14px] font-semibold hover:bg-zebra" href="/api/admin/businesses.csv">Export list</a>
          {cap.full ? <span className="text-[13px] text-ink-soft">Company limit reached</span> : <LinkButton variant="primary" href="/admin/businesses/new" hotkey="F2">+ New business</LinkButton>}
        </>} />
      <form action="/admin/businesses" className="mb-3 flex flex-wrap items-center gap-2">
        {status !== "all" && <input type="hidden" name="status" value={status} />}
        <input name="q" defaultValue={sp.q ?? ""} placeholder="Search name, owner, subdomain, #id" className="h-9 w-[280px] rounded-lg border border-line bg-white px-3 text-[13.5px] focus:border-accent focus:outline-none" />
        <Segments active={status} href={(k) => href({ status: k })} items={STATUS_TABS.map(([k, label]) => ({ key: k, label, count: base.filter((r) => inTab(r, k)).length }))} />
        <select name="plan" defaultValue={sp.plan ?? ""} className="h-9 rounded-lg border border-line bg-white px-2.5 text-[13.5px]">
          <option value="">Plan: all</option>{plans.map(({ p }) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select name="data" defaultValue={sp.data ?? ""} className="h-9 rounded-lg border border-line bg-white px-2.5 text-[13.5px]">
          {DATA_OPTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <button className="h-9 rounded-lg border border-line bg-white px-3 text-[13.5px] font-semibold hover:bg-zebra">Filter</button>
        {(q || sp.plan || sp.data) && <Link href={href({ q: undefined, plan: undefined, data: undefined })} className="text-[13px] text-accent hover:underline">Clear</Link>}
      </form>
      <Box>
        {rows.length === 0 ? <Empty>{all.length === 0 ? "No businesses yet. Create the first one with + New business." : "No business matches these filters."}</Empty> : (
          <div className="max-xl:overflow-x-auto">
            <table className="dt">
              <thead><tr><th>Business</th><th>Owner</th><th>Plan</th><th>Status</th><th>Paid until</th><th>Data</th><th className="num">Users</th><th className="num">Shops</th><th className="num">PCs</th><th>Last sale</th><th /></tr></thead>
              <tbody>{rows.map((r) => {
                const end = r.sub.periodEnd;
                const ending = r.sub.state === "past_due" ? <Sub red>{days(r.sub.daysLeft)} to read-only</Sub>
                  : r.sub.state === "trial" || r.sub.state === "active" ? (r.sub.daysLeft != null ? <Sub>{days(r.sub.daysLeft)} left</Sub> : null) : null;
                return (
                  <tr key={r.id} className={r.is_active ? "" : "opacity-60"}>
                    <td><Link className="font-semibold text-brand hover:underline" href={`/admin/businesses/${r.id}`}>{r.name}</Link><Sub>#{r.id}{r.subdomain ? ` · ${r.subdomain}` : ""} · since {fmtDateShort(r.created_at)}</Sub></td>
                    <td className="max-w-[200px] truncate text-[13px]">{r.owner ?? "—"}</td>
                    <td>{r.plan ?? "—"}{r.plan && <Sub>{priceLabel(r.price, r.period)}{r.custom_price ? " · own price" : ""}</Sub>}</td>
                    <td><StatusPill state={r.sub.state} active={r.is_active} /></td>
                    <td className="whitespace-nowrap">{end ? fmtDateShort(end) : r.plan ? "No end" : "—"}{ending}</td>
                    <td className="max-w-[180px] text-[13px]"><DataLabel kind={r.data_kind} status={r.data_status} host={r.data_host} /></td>
                    <td className="num">{r.users}</td>
                    <td className="num">{r.locations ?? "—"}</td>
                    <td className="num">{r.pcs}</td>
                    <td className="whitespace-nowrap">{r.last_sale ? fmtDateShort(r.last_sale) : "—"}</td>
                    <td className="whitespace-nowrap text-right">
                      <span className="inline-flex gap-1">
                        {r.data_kind !== "offline" && <LoginAsOwner businessId={r.id} name={r.name} />}
                        <Link href={`/admin/businesses/${r.id}`} className="inline-flex h-7 items-center rounded-lg border border-line bg-white px-2.5 text-[12.5px] font-semibold hover:bg-zebra">Open</Link>
                      </span>
                    </td>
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
