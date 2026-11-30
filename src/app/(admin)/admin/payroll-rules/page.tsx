import { AdminHeader, Box, Empty, LinkTabs } from "@/components/admin/ui";
import { StarterRulesView } from "@/components/admin/StarterRules";
import { listStarterRules } from "@/lib/services/deduction-starters";
import { activeCountries, countryByCode } from "@/lib/countries";

export const dynamic = "force-dynamic";

/** docs/32 §7.6 — Super admin › Payroll rules: the standard deduction rules each country's businesses start with. */
export default async function PayrollRulesPage({ searchParams }: { searchParams: Promise<{ country?: string }> }) {
  const all = await listStarterRules();
  const codes = [...new Set(all.map((r) => r.countryCode))];
  const want = (await searchParams).country?.toUpperCase();
  const country = want && countryByCode(want) ? want : codes[0] ?? "IN";
  const tabs = [...new Set([...codes, ...(codes.includes(country) ? [] : [country])])].map((c) => ({ key: c, label: countryByCode(c)?.name ?? c, count: all.filter((r) => r.countryCode === c && r.isActive).length }));
  const rows = all.filter((r) => r.countryCode === country).map((r) => ({ ...r, createdAt: undefined, updatedAt: undefined }));
  const c = countryByCode(country);
  return (
    <div className="flex flex-col gap-3.5">
      <AdminHeader title="Payroll rules" subtitle="The standard deductions (PF, ESI, GOSI …) a business starts with, by its country. A business gets them on its first visit to Deduction rules, or with “Load … rules again”, and can then change its own copy." />
      <Box>
        <div className="border-b border-line-soft px-1.5"><LinkTabs tabs={tabs} active={country} href={(k) => `/admin/payroll-rules?country=${k}`} /></div>
        <StarterRulesView rows={rows as never} country={country} sym={c?.currencySymbol ?? ""}
          countries={activeCountries().map((x) => ({ code: x.code, name: x.name }))} />
        {rows.length === 0 && <Empty>No standard rules for {c?.name ?? country} yet — businesses there start with none and add their own. Add the first with + New rule.</Empty>}
      </Box>
    </div>
  );
}
