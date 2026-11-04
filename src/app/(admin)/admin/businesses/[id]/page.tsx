import { notFound } from "next/navigation";
import { Badge, Card, PageHeader } from "@/components/ui";
import { getBusinessAdmin, licensingOf, listPlans } from "@/lib/services/platform";
import { AdminDevices } from "@/components/admin/AdminDevices";
import { OfflineActivation } from "@/components/admin/OfflineActivation";
import { SubBadge } from "@/components/admin/SubBadge";
import { SubscriptionActions } from "@/components/admin/SubscriptionActions";
import { TenantActions } from "@/components/admin/TenantActions";
import { MoveBusiness } from "@/components/admin/MoveBusiness";
import { BusinessSwitch } from "@/components/admin/BusinessSwitch";
import { BusinessUsers } from "@/components/admin/BusinessUsers";
import { ChangeDatabaseAddress } from "@/components/admin/ChangeDatabaseAddress";
import { SCHEMA_VERSION } from "@/lib/db/migrate";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function BusinessAdminPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [d, plans, lic] = await Promise.all([getBusinessAdmin(Number(id)), listPlans(), licensingOf(Number(id))]);
  if (!d) notFound();
  const { business: b, subscription: sub, plan, state } = d;
  const lim = (n: number, max: number | null | undefined) => `${n}${max ? ` / ${max}` : ""}`;
  return (
    <div>
      <PageHeader title={b.name} subtitle={`Business #${b.id} · created ${fmtDate(b.createdAt)}${b.isActive ? "" : " · switched off"}`}
        actions={<div className="flex items-center gap-2">{!b.isActive && <Badge tone="red">Switched off</Badge>}<BusinessSwitch businessId={b.id} active={b.isActive} /></div>} />
      <div className="grid gap-3 lg:grid-cols-[1fr_380px]">
        <div className="flex flex-col gap-3">
          <Card className="flex flex-col gap-2">
            <h2 className="flex items-center gap-2 font-bold">Subscription <SubBadge state={state.state} /></h2>
            {!sub || !plan ? <p className="text-[12.5px] text-ink-soft">No plan yet — the business works without limits until one is assigned.</p> : (
              <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-[12.5px] sm:grid-cols-4">
                <div><dt className="text-ink-soft">Plan</dt><dd className="font-medium">{plan.name}</dd></div>
                <div><dt className="text-ink-soft">Paid until</dt><dd className="font-medium">{sub.periodEnd ? fmtDate(sub.periodEnd) : "no end"}</dd></div>
                <div><dt className="text-ink-soft">Read-only after</dt><dd className="font-medium">{state.graceUntil ? fmtDate(state.graceUntil) : "—"}</dd></div>
                <div><dt className="text-ink-soft">PCs allowed</dt><dd className="font-medium">{sub.devicesAllowed}</dd></div>
                <div><dt className="text-ink-soft">Users</dt><dd className="font-medium">{lim(d.usage.users, plan.features.maxUsers)}</dd></div>
                <div><dt className="text-ink-soft">Shops</dt><dd className="font-medium">{lim(d.usage.locations, plan.features.maxLocations)}</dd></div>
                <div><dt className="text-ink-soft">Updates until</dt><dd className="font-medium">{sub.updatesUntil ? fmtDate(sub.updatesUntil) : "—"}</dd></div>
                <div><dt className="text-ink-soft">Price</dt><dd className="font-medium">{fmt(plan.price, "₹")}</dd></div>
              </dl>
            )}
          </Card>
          <Card className="flex flex-col gap-2">
            <h2 className="font-bold">Data</h2>
            {!d.tenant ? <p className="text-[12.5px] text-ink-soft">In the shared (control) database — the way businesses were kept before each got its own.</p>
              : d.tenant.kind === "offline" ? <p className="text-[12.5px] text-ink-soft">Offline only: the data is on the business&apos;s desktop PCs; there is no cloud database.</p>
              : (
                <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-[12.5px] sm:grid-cols-4">
                  <div><dt className="text-ink-soft">Database host</dt><dd className="font-mono font-medium">{d.tenant.host ?? "—"}</dd></div>
                  <div><dt className="text-ink-soft">Status</dt><dd className="font-medium">{d.tenant.status}</dd></div>
                  <div><dt className="text-ink-soft">Schema version</dt><dd className="font-medium">{d.tenant.schemaVersion} / {SCHEMA_VERSION}</dd></div>
                  <div><dt className="text-ink-soft">Subdomain</dt><dd className="font-medium">{b.subdomain ?? "—"}</dd></div>
                </dl>
              )}
            {d.tenant?.lastError && <p className="rounded-md bg-red-50 px-2 py-1 text-[12px] text-red-800">{d.tenant.lastError}</p>}
            {d.tenant?.kind === "cloud" && <TenantActions businessId={b.id} behind={d.tenant.schemaVersion < SCHEMA_VERSION || d.tenant.status !== "ready"} />}
            {d.tenant?.kind === "cloud" && <ChangeDatabaseAddress businessId={b.id} />}
            {(!d.tenant || (d.tenant.kind === "cloud" && d.tenant.status === "ready")) && <MoveBusiness businessId={b.id} mode={d.tenant ? "moved" : "shared"} />}
          </Card>
          <AdminDevices businessId={b.id} devices={lic.devices} keys={lic.keys} />
          <OfflineActivation businessId={b.id} />
          <Card>
            <h2>Payments</h2>
            {d.payments.length === 0 ? <p className="text-[12.5px] text-ink-soft">No payments recorded.</p> : (
              <table className="dt"><thead><tr><th>Paid on</th><th className="num">Amount</th><th>Method</th><th>Reference</th><th>Periods</th><th>Paid until</th><th>By</th></tr></thead>
                <tbody>{d.payments.map(({ p, by }) => <tr key={p.id}><td>{fmtDate(p.paidAt)}</td><td className="num">{fmt(p.amount, "₹")}</td><td>{p.method}</td><td className="font-mono text-[12px]">{p.reference ?? "—"}</td><td>{p.periods}</td><td>{p.periodEndAfter ? fmtDate(p.periodEndAfter) : "—"}</td><td>{by ?? "—"}</td></tr>)}</tbody></table>
            )}
          </Card>
          <BusinessUsers businessId={b.id} users={d.users} canManage={d.tenant?.kind !== "offline"} unreadable={d.usersUnreadable && d.tenant?.kind !== "offline"} />
        </div>
        <SubscriptionActions businessId={b.id} subscription={sub ? { id: sub.id, status: sub.status, devicesAllowed: sub.devicesAllowed } : null} currentPlanId={plan?.id ?? null}
          plans={plans.filter(({ p }) => p.isActive || p.id === plan?.id).map(({ p }) => ({ id: p.id, name: p.name, trialDays: p.trialDays, price: p.price, period: p.period, devicesIncluded: p.devicesIncluded }))} />
      </div>
    </div>
  );
}
