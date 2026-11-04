import Link from "next/link";
import { LinkButton } from "@/components/ui";
import { AdminHeader, Box, Empty, Pill, Segments } from "@/components/admin/ui";
import { listPlans } from "@/lib/services/platform";
import { OPTIONAL_MODULES, PRICING_LABELS, SETUP_LABELS } from "@/lib/platform/constants";
import { inr, PER, priceLabel } from "@/lib/platform/admin-format";

export const dynamic = "force-dynamic";

const MODULE_LABELS: Record<(typeof OPTIONAL_MODULES)[number], string> = {
  kitchen: "Kitchen & cutting screens", printer: "Printers", delivery: "Delivery", manufacturing: "Manufacturing", lanes: "Lanes", commissions: "Commissions",
};
const SHORT_PRICING: Record<string, string> = { per_business: "Per business", per_device: "Per PC", one_time: "One time" };

export default async function PlansPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const show = (await searchParams).show === "retired" ? "retired" : "sale";
  const all = await listPlans();
  const rows = all.filter(({ p }) => (show === "sale" ? p.isActive : !p.isActive));
  const top = Math.max(0, ...all.filter(({ p }) => p.isActive).map((x) => x.businesses));
  return (
    <div className="flex flex-col gap-3.5">
      <AdminHeader title="Plans" subtitle="What businesses can buy: monthly or yearly per business, per PC, or one time for offline shops"
        actions={<>
          <Segments active={show} href={(k) => (k === "sale" ? "/admin/plans" : "/admin/plans?show=retired")} items={[{ key: "sale", label: "On sale", count: all.filter(({ p }) => p.isActive).length }, { key: "retired", label: "Retired", count: all.filter(({ p }) => !p.isActive).length }]} />
          <LinkButton variant="primary" href="/admin/plans/new">+ New plan</LinkButton>
        </>} />
      {rows.length === 0 ? <Box><Empty>{show === "sale" ? "No plans on sale yet. Create the first one with + New plan." : "No retired plans."}</Empty></Box> : <>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {rows.map(({ p, businesses }) => {
            const mods = p.features.modules;
            const popular = p.isActive && businesses > 0 && businesses === top;
            const points: Array<[boolean, string]> = [
              [true, p.pricingStyle === "one_time" ? `Desktop app on ${p.devicesIncluded} PC${p.devicesIncluded === 1 ? "" : "s"}` : `${p.setups.includes("cloud") ? "Website + " : ""}${p.devicesIncluded} PC${p.devicesIncluded === 1 ? "" : "s"}${Number(p.extraDevicePrice) > 0 ? ` (+${inr(p.extraDevicePrice)} per extra)` : ""}`],
              [true, `${p.features.maxUsers ? `${p.features.maxUsers} users` : "Any number of users"} · ${p.features.maxLocations ? `${p.features.maxLocations} shop${p.features.maxLocations === 1 ? "" : "s"}` : "any number of shops"}`],
              ...(!mods ? [[true, "Every module (kitchen screens, delivery, printers…)"] as [boolean, string]]
                : OPTIONAL_MODULES.filter((m) => m === "kitchen" || m === "delivery" || mods.includes(m)).map((m): [boolean, string] => [mods.includes(m), MODULE_LABELS[m]])),
              ...(p.updatesMonths ? [[true, `Updates for ${p.updatesMonths} months`] as [boolean, string]] : []),
              [p.trialDays > 0, p.trialDays > 0 ? `${p.trialDays}-day free trial` : "No free trial"],
            ];
            return (
              <div key={p.id} className={`flex flex-col gap-2.5 rounded-[10px] bg-white p-4 ${popular ? "border-2 border-brand" : "border border-line"}`}>
                <h3 className="flex items-center gap-2 text-[16px] font-semibold">{p.name}{popular && <Pill tone="soft">Most used</Pill>}{!p.isActive && <Pill tone="grey">Retired</Pill>}</h3>
                <div className="text-[28px] font-semibold leading-none tracking-tight">{inr(p.price)} <span className="text-[13px] font-normal text-ink-soft">{p.period === "none" ? "one time" : `/ ${PER[p.period] ?? p.period}`}</span></div>
                {p.description && <p className="text-[13px] text-ink-soft">{p.description}</p>}
                <ul className="flex flex-col gap-1 text-[13px]">
                  {points.map(([yes, text]) => <li key={text} className={yes ? "text-ink" : "text-ink-soft"}><span className={`mr-2 font-bold ${yes ? "text-accent" : ""}`}>{yes ? "✓" : "–"}</span>{text}</li>)}
                </ul>
                <div className="mt-auto flex items-center gap-2 border-t border-line-soft pt-2.5 text-[13px] text-ink-soft">
                  <Link href={`/admin/businesses?plan=${p.id}`} className="hover:underline"><b className="text-ink">{businesses}</b> business{businesses === 1 ? "" : "es"}</Link>
                  <Link href={`/admin/plans/${p.id}`} className="ml-auto inline-flex h-7 items-center rounded-lg border border-line bg-white px-2.5 text-[12.5px] font-semibold text-ink hover:bg-zebra">Edit</Link>
                </div>
              </div>
            );
          })}
        </div>
        <Box title="Compare">
          <div className="max-xl:overflow-x-auto">
            <table className="dt">
              <thead><tr><th>Plan</th><th>Pricing</th><th className="num">Price</th><th>PCs</th><th>Users</th><th>Shops</th><th>Setups</th><th>Trial</th><th>Check-in / offline days</th><th>Grace</th><th className="num">Businesses</th></tr></thead>
              <tbody>{rows.map(({ p, businesses }) => (
                <tr key={p.id}>
                  <td><Link href={`/admin/plans/${p.id}`} className="font-semibold text-brand hover:underline">{p.name}</Link></td>
                  <td title={PRICING_LABELS[p.pricingStyle as keyof typeof PRICING_LABELS]}>{SHORT_PRICING[p.pricingStyle] ?? p.pricingStyle}</td>
                  <td className="num whitespace-nowrap">{priceLabel(p.price, p.period)}</td>
                  <td>{p.devicesIncluded}{Number(p.extraDevicePrice) > 0 && ` (+${inr(p.extraDevicePrice)})`}{p.maxDevices ? `, max ${p.maxDevices}` : ""}</td>
                  <td>{p.features.maxUsers ?? "Any"}</td>
                  <td>{p.features.maxLocations ?? "Any"}</td>
                  <td className="text-[12.5px]">{p.setups.map((x) => SETUP_LABELS[x as keyof typeof SETUP_LABELS] ?? x).join(", ")}</td>
                  <td>{p.trialDays ? `${p.trialDays} days` : "—"}</td>
                  <td>{p.checkinDays} / {p.offlineLicenceDays}</td>
                  <td>{p.graceDays} days</td>
                  <td className="num">{businesses}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </Box>
      </>}
    </div>
  );
}
