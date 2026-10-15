import { notFound } from "next/navigation";
import { Card, PageHeader } from "@/components/ui";
import { getBusinessAdmin, listPlans } from "@/lib/services/platform";
import { SubBadge } from "@/components/admin/SubBadge";
import { SubscriptionActions } from "@/components/admin/SubscriptionActions";
import { fmt } from "@/components/documents/money";
import { fmtDate, fmtDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function BusinessAdminPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [d, plans] = await Promise.all([getBusinessAdmin(Number(id)), listPlans()]);
  if (!d) notFound();
  const { business: b, subscription: sub, plan, state } = d;
  const lim = (n: number, max: number | null | undefined) => `${n}${max ? ` / ${max}` : ""}`;
  return (
    <div>
      <PageHeader title={b.name} subtitle={`Business #${b.id} · created ${fmtDate(b.createdAt)}`} />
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
          <Card>
            <h2>Payments</h2>
            {d.payments.length === 0 ? <p className="text-[12.5px] text-ink-soft">No payments recorded.</p> : (
              <table className="dt"><thead><tr><th>Paid on</th><th className="num">Amount</th><th>Method</th><th>Reference</th><th>Periods</th><th>Paid until</th><th>By</th></tr></thead>
                <tbody>{d.payments.map(({ p, by }) => <tr key={p.id}><td>{fmtDate(p.paidAt)}</td><td className="num">{fmt(p.amount, "₹")}</td><td>{p.method}</td><td className="font-mono text-[12px]">{p.reference ?? "—"}</td><td>{p.periods}</td><td>{p.periodEndAfter ? fmtDate(p.periodEndAfter) : "—"}</td><td>{by ?? "—"}</td></tr>)}</tbody></table>
            )}
          </Card>
          <Card>
            <h2>Owners</h2>
            <ul className="text-[12.5px]">{d.owners.map((o) => <li key={o.id} className="py-0.5">{o.name} · {o.email ?? "—"} · last sign-in {o.lastLoginAt ? fmtDateTime(o.lastLoginAt) : "never"}</li>)}</ul>
          </Card>
        </div>
        <SubscriptionActions businessId={b.id} subscription={sub ? { id: sub.id, status: sub.status, devicesAllowed: sub.devicesAllowed } : null} currentPlanId={plan?.id ?? null}
          plans={plans.filter(({ p }) => p.isActive || p.id === plan?.id).map(({ p }) => ({ id: p.id, name: p.name, trialDays: p.trialDays, price: p.price, period: p.period, devicesIncluded: p.devicesIncluded }))} />
      </div>
    </div>
  );
}
