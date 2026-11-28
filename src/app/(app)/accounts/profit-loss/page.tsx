import Decimal from "decimal.js";
import { can, requirePermission } from "@/lib/auth/session";
import { str, type SPRec } from "@/lib/list-params";
import { resolveRange } from "@/lib/reports/range";
import { PageHeader } from "@/components/ui";
import { AccountsTabs, DateFilter } from "@/components/accounts/AccountsChrome";
import { TwoSided, type SideItem } from "@/components/accounts/TwoSided";
import { profitLoss } from "@/lib/services/accounts-reports";
import { seesAllBranches } from "@/lib/auth/locations";
import { AllBranchesOnly } from "@/components/accounts/AllBranchesOnly";

/** Profit & Loss, Tally layout: trading account → gross profit, then indirect items → net profit. */
export default async function ProfitLossPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("report.profit_loss");
  if (!seesAllBranches(session)) return <AllBranchesOnly title="Profit & Loss" />;
  const sp = await searchParams; const b = session.business!;
  const fy = resolveRange({}, b.timeZone ?? "Asia/Kolkata", b.fyStartMonth ?? 4, "fy");
  const from = str(sp, "from") || fy.from || null, to = str(sp, "to") || fy.to;
  const pl = await profitLoss(session, { from, to });
  const sym = b.currencySymbol;
  const gross = new Decimal(pl.grossProfit), net = new Decimal(pl.netProfit);
  const sum = (xs: SideItem[]) => xs.reduce((a, x) => a.plus(x.amount), new Decimal(0));
  const tDr: SideItem[] = [...pl.trading.debit, ...(gross.gte(0) ? [{ label: "Gross profit c/o", amount: gross.toFixed(2), bold: true, tone: "green" as const }] : [])];
  const tCr: SideItem[] = [...pl.trading.credit, ...(gross.lt(0) ? [{ label: "Gross loss c/o", amount: gross.neg().toFixed(2), bold: true, tone: "red" as const }] : [])];
  const pDr: SideItem[] = [...(gross.lt(0) ? [{ label: "Gross loss b/f", amount: gross.neg().toFixed(2), bold: true }] : []), ...pl.pl.debit, ...(net.gte(0) ? [{ label: "Net profit", amount: net.toFixed(2), bold: true, tone: "green" as const }] : [])];
  const pCr: SideItem[] = [...(gross.gte(0) ? [{ label: "Gross profit b/f", amount: gross.toFixed(2), bold: true }] : []), ...pl.pl.credit, ...(net.lt(0) ? [{ label: "Net loss", amount: net.neg().toFixed(2), bold: true, tone: "red" as const }] : [])];
  return (
    <div>
      <PageHeader title="Profit & Loss" subtitle={`${from ?? "Start"} to ${to}`} tabs={<AccountsTabs current="pl" show={{ chart: can(session, "account.view"), pl: can(session, "report.profit_loss"), bs: can(session, "report.balance_sheet") }} />} />
      <DateFilter from={from} to={to} />
      <h2 className="mb-1.5 text-[13px] font-semibold">Trading account</h2>
      <TwoSided leftTitle="Particulars (Dr)" rightTitle="Particulars (Cr)" left={tDr} right={tCr} leftTotal={sum(tDr).toFixed(2)} rightTotal={sum(tCr).toFixed(2)} sym={sym} from={from} to={to} />
      <h2 className="mb-1.5 mt-4 text-[13px] font-semibold">Profit &amp; loss account</h2>
      <TwoSided leftTitle="Particulars (Dr)" rightTitle="Particulars (Cr)" left={pDr} right={pCr} leftTotal={sum(pDr).toFixed(2)} rightTotal={sum(pCr).toFixed(2)} sym={sym} from={from} to={to} />
      <p className="mt-2 text-[11.5px] text-ink-soft">Opening stock = stock value the day before the period starts (plus stock entered as opening stock during it); closing stock = stock value at the end, both at FIFO cost from the stock ledger.</p>
    </div>
  );
}
