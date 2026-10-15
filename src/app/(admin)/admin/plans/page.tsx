import Link from "next/link";
import { Badge, Card, LinkButton, PageHeader } from "@/components/ui";
import { listPlans } from "@/lib/services/platform";
import { PERIOD_LABELS, PRICING_LABELS, SETUP_LABELS } from "@/lib/platform/constants";
import { fmt } from "@/components/documents/money";

export const dynamic = "force-dynamic";

export default async function PlansPage() {
  const rows = await listPlans();
  return (
    <div>
      <PageHeader title="Plans" subtitle="What businesses can buy — subscriptions per business or per PC, or one-time" actions={<LinkButton variant="primary" href="/admin/plans/new">+ New plan</LinkButton>} />
      <Card>
        {rows.length === 0 ? <p className="text-[12.5px] text-ink-soft">No plans yet — create the first one.</p> : (
          <table className="dt">
            <thead><tr><th>Plan</th><th>Pricing</th><th className="num">Price</th><th>PCs</th><th>Setups</th><th>Limits</th><th className="num">Businesses</th><th /></tr></thead>
            <tbody>{rows.map(({ p, businesses }) => (
              <tr key={p.id}>
                <td><Link className="font-medium text-brand hover:underline" href={`/admin/plans/${p.id}`}>{p.name}</Link>{!p.isActive && <> <Badge>inactive</Badge></>}<div className="text-[11.5px] text-ink-soft">{p.description}</div></td>
                <td>{PRICING_LABELS[p.pricingStyle as keyof typeof PRICING_LABELS] ?? p.pricingStyle}{p.trialDays > 0 && <div className="text-[11.5px] text-ink-soft">{p.trialDays}-day trial</div>}</td>
                <td className="num">{fmt(p.price, "₹")}<div className="text-[11.5px] text-ink-soft">/ {PERIOD_LABELS[p.period as keyof typeof PERIOD_LABELS] ?? p.period}</div></td>
                <td>{p.devicesIncluded} incl.{Number(p.extraDevicePrice) > 0 && <div className="text-[11.5px] text-ink-soft">+{fmt(p.extraDevicePrice, "₹")} each</div>}</td>
                <td className="text-[12px]">{p.setups.map((x) => SETUP_LABELS[x as keyof typeof SETUP_LABELS] ?? x).join(", ")}</td>
                <td className="text-[12px]">{p.features.maxUsers ? `${p.features.maxUsers} users` : "∞ users"} · {p.features.maxLocations ? `${p.features.maxLocations} shops` : "∞ shops"}{p.features.modules && <div className="text-ink-soft">{p.features.modules.join(", ") || "no optional modules"}</div>}</td>
                <td className="num">{businesses}</td>
                <td><Link className="text-[12px] text-brand hover:underline" href={`/admin/plans/${p.id}`}>Edit</Link></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
