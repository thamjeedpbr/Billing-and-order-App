import Link from "next/link";
import { AdminHeader, Box, Empty, LinkTabs, Pill, Segments, Sub } from "@/components/admin/ui";
import { EinvAccounts, EinvProviders } from "@/components/admin/EinvoicingAdmin";
import { adminEinvOverview } from "@/lib/services/uae-einv-admin";
import { EINV_MODE_LABEL, type EinvMode } from "@/lib/uae/providers";

export const dynamic = "force-dynamic";

type SP = Promise<Record<string, string | string[] | undefined>>;
type Row = Awaited<ReturnType<typeof adminEinvOverview>>["companies"][number];
const problem = (r: Row) => r.mode !== "off" && r.mode != null && (!r.account || r.account.status === "failing" || r.account.status === "off");
const FILTERS = [
  { key: "all", label: "All", test: () => true },
  { key: "quikpair", label: "Quikpair's provider", test: (r: Row) => r.mode === "quikpair" },
  { key: "own", label: "Its own provider", test: (r: Row) => r.mode === "own" },
  { key: "none", label: "Not set up", test: (r: Row) => r.mode == null || r.mode === "off" },
  { key: "problems", label: "Problems", test: problem },
] as const;
const GROUP: Record<string, string> = { large: "≥ AED 50M · 1 Jan 2027", small: "< AED 50M · 1 Jul 2027", government: "Government · 1 Oct 2027" };
/** numeric(18,4) price for show: at least 2 decimals, no trailing zeros past that (0.5000 → 0.50, 0.1250 → 0.125). */
const aed = (v: string) => v.replace(/^(\d+\.\d\d\d*?)0+$/, "$1").replace(/^(\d+)$/, "$1.00");
const BILLING: Record<string, string> = { included: "Bills included, extras charged", per_bill: "Charge every bill", none: "Not charged" };

/** Super admin › E-invoicing (UAE) — docs/37 §12: every UAE company's choice, our provider accounts, the provider list. */
export default async function EinvoicingAdminPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const tab = sp.tab === "accounts" || sp.tab === "providers" ? sp.tab : "companies";
  const o = await adminEinvOverview();
  const f = FILTERS.find((x) => x.key === sp.show) ?? FILTERS[0];
  const shown = o.companies.filter(f.test);
  return (
    <div className="flex flex-col gap-3.5">
      <AdminHeader title="E-invoicing (UAE)" subtitle="UAE companies only: who sends through Quikpair's provider, who has their own, and what is going wrong. A company's choice is made on its E-invoicing (UAE) tab." />
      <LinkTabs active={tab} href={(k) => (k === "companies" ? "/admin/einvoicing" : `/admin/einvoicing?tab=${k}`)} tabs={[
        { key: "companies", label: "Companies", count: o.companies.length }, { key: "accounts", label: "Our provider accounts", count: o.accounts.length }, { key: "providers", label: "Provider list", count: o.providers.length },
      ]} />

      {tab === "companies" && (
        <Box title={<>UAE companies<span className="ml-auto"><Segments active={f.key} href={(k) => (k === "all" ? "/admin/einvoicing" : `/admin/einvoicing?show=${k}`)}
          items={FILTERS.map((x) => ({ key: x.key, label: x.label, count: o.companies.filter(x.test).length }))} /></span></>}>
          {shown.length === 0 ? <Empty>{o.companies.length ? "None here." : "No business in the United Arab Emirates yet."}</Empty> : (
            <div className="overflow-x-auto">
              <table className="dt">
                <thead><tr><th>Company</th><th>Group / go-live</th><th>Where e-invoices go</th><th>Provider</th><th>Peppol ID</th><th>Status</th><th>Billing</th></tr></thead>
                <tbody>{shown.map((r) => (
                  <tr key={r.id}>
                    <td><Link href={`/admin/businesses/${r.id}?tab=einvoicing`} className="font-semibold text-brand hover:underline">{r.name}</Link><Sub>#{r.id}{r.trn ? ` · TRN ${r.trn}` : " · no TRN"}</Sub></td>
                    <td>{r.revenueGroup ? GROUP[r.revenueGroup] : <span className="text-ink-soft">—</span>}</td>
                    <td>{r.mode && r.mode !== "off" ? <Pill tone={r.mode === "quikpair" ? "blue" : "soft"}>{EINV_MODE_LABEL[r.mode as EinvMode]}</Pill> : <Pill tone="grey">Not set up</Pill>}{r.locked && <Sub>locked</Sub>}</td>
                    <td>{r.account ? <>{r.account.provider}<Sub>{r.account.owner === "platform" ? `our account: ${r.account.label}` : "their contract"} · {r.account.env === "live" ? "live" : "test"}</Sub></> : <span className="text-ink-soft">—</span>}</td>
                    <td className="whitespace-nowrap">{r.participantId ?? <span className="text-ink-soft">—</span>}{r.registration === "registered" ? <Sub>registered</Sub> : r.registration === "pending_emaratax" ? <Sub>waiting for EmaraTax</Sub> : null}</td>
                    <td>{problem(r) ? <Pill tone="redsoft">{!r.account ? "No keys yet" : r.account.status === "off" ? "Account off" : "Sign-in failing"}</Pill>
                      : r.account?.status === "connected" ? <Pill tone="blue">Working</Pill> : r.mode && r.mode !== "off" ? <Pill tone="grey">Not tried yet</Pill> : <span className="text-ink-soft">—</span>}
                      {r.account?.lastError && <Sub red>{r.account.lastError}</Sub>}</td>
                    <td>{r.mode === "quikpair" ? <>{BILLING[r.billing ?? "included"]}{r.billing === "per_bill" && r.pricePerBill && <Sub>AED {aed(r.pricePerBill)} / bill</Sub>}{(r.billing ?? "included") === "included" && <Sub>{r.billsIncluded ?? 0} / {r.billsPer === "year" ? "year" : "month"} included{r.pricePerBill ? ` · AED ${aed(r.pricePerBill)} each extra` : ""}</Sub>}</> : r.mode === "own" ? <span className="text-ink-soft">Not billed by us</span> : <span className="text-ink-soft">—</span>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </Box>
      )}
      {tab === "accounts" && <EinvAccounts accounts={o.accounts} providers={o.providers} timeZone="Asia/Dubai" />}
      {tab === "providers" && <EinvProviders providers={o.providers} />}
    </div>
  );
}
