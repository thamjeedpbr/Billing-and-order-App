import { can, requirePermission } from "@/lib/auth/session";
import { str, type SPRec } from "@/lib/list-params";
import { localDate } from "@/lib/reports/range";
import { PageHeader } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { AccountsTabs, DateFilter } from "@/components/accounts/AccountsChrome";
import { TwoSided, type SideItem } from "@/components/accounts/TwoSided";
import { balanceSheet } from "@/lib/services/accounts-reports";
import { seesAllBranches } from "@/lib/auth/locations";
import { AllBranchesOnly } from "@/components/accounts/AllBranchesOnly";

/** Balance Sheet as of a date: liabilities & capital (incl. profit to date) | assets (incl. closing stock). */
export default async function BalanceSheetPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("report.balance_sheet");
  if (!seesAllBranches(session)) return <AllBranchesOnly title="Balance sheet" />;
  const sp = await searchParams; const b = session.business!;
  const asOf = str(sp, "asOf") || localDate(b.timeZone ?? "Asia/Kolkata");
  const bs = await balanceSheet(session, asOf);
  const sym = b.currencySymbol;
  const profit = Number(bs.profit);
  const left: SideItem[] = [
    ...bs.liabilities.map((g) => ({ label: g.name, amount: g.total, ledgers: g.ledgers })),
    ...(Number(bs.introducedStock) ? [{ label: "Opening stock brought in", amount: bs.introducedStock }] : []),
    { label: profit >= 0 ? "Profit & Loss A/c (profit to date)" : "Profit & Loss A/c (loss to date)", amount: bs.profit, bold: true, tone: profit >= 0 ? "green" as const : "red" as const },
  ];
  const right: SideItem[] = [
    ...bs.assets.map((g) => ({ label: g.name, amount: g.total, ledgers: g.ledgers })),
    { label: "Stock-in-hand (closing stock)", amount: bs.stock },
  ];
  const balanced = Math.abs(Number(bs.difference)) < 0.01;
  return (
    <div>
      <PageHeader title="Balance Sheet" subtitle={`as of ${asOf}`} tabs={<AccountsTabs current="bs" show={{ chart: can(session, "account.view"), pl: can(session, "report.profit_loss"), bs: can(session, "report.balance_sheet") }} />} />
      <DateFilter asOf={asOf} extra={<span className={`ml-auto text-[12.5px] font-medium ${balanced ? "text-accent" : "text-red-700"}`}>{balanced ? "✓ Balanced" : `Out by ${fmt(bs.difference, sym)}`}</span>} />
      <TwoSided leftTitle="Liabilities & capital" rightTitle="Assets" left={left} right={right} leftTotal={bs.liabTotal} rightTotal={bs.assetTotal} sym={sym} to={asOf} flipLeft />
      <p className="mt-2 text-[11.5px] text-ink-soft">A customer who paid in advance is under Advances from Customers, a supplier you paid ahead under Advances to Suppliers.</p>
    </div>
  );
}
