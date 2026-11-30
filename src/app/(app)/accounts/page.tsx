import { and, eq, isNull } from "drizzle-orm";
import { requirePermission, can } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { str, type SPRec } from "@/lib/list-params";
import { resolveRange } from "@/lib/reports/range";
import { PageHeader } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { AccountsTabs, DateFilter, DrCr, LedgerLink, PayReceive } from "@/components/accounts/AccountsChrome";
import { LedgerEditor, type EditableLedger } from "@/components/accounts/LedgerEditor";
import { PostSalariesButton } from "@/components/money/PostSalaries";
import { BooksLock } from "@/components/accounts/BooksLock";
import { ensureDefaultLedgers, trialBalance } from "@/lib/services/accounts-reports";
import { seesAllBranches } from "@/lib/auth/locations";
import { AllBranchesOnly } from "@/components/accounts/AllBranchesOnly";

/** Chart of accounts = trial balance by group: every ledger's opening, period Dr / Cr and closing (modules/accounting.md). */
export default async function ChartOfAccounts({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("account.view");
  if (!seesAllBranches(session)) return <AllBranchesOnly title="Chart of accounts" />;
  const sp = await searchParams;
  const b = session.business!;
  const fy = resolveRange({}, b.timeZone ?? "Asia/Kolkata", b.fyStartMonth ?? 4, "fy");
  const from = str(sp, "from") || fy.from || null, to = str(sp, "to") || fy.to || null;
  await ensureDefaultLedgers(session);
  const db = await getDb();
  const [tb, chart] = await Promise.all([
    trialBalance(session, { from, to }),
    db.select().from(s.ledgers).where(and(eq(s.ledgers.businessId, b.id), isNull(s.ledgers.deletedAt))),
  ]);
  const editable = new Map<string, EditableLedger>(chart.map((l) => [`ledger:${l.id}`, { id: l.id, name: l.name, groupKey: l.groupKey, openingBalance: l.openingBalance, openingDc: l.openingDc as "dr" | "cr", note: l.note }]));
  const manage = can(session, "account.chart.manage");
  const pay = can(session, "payment.create");
  const sym = b.currencySymbol;
  const balanced = Math.abs(Number(tb.difference)) < 0.01;
  return (
    <div>
      <PageHeader title="Accounts" subtitle="Double-entry books, built from your sales, purchases, expenses, payments and journals" tabs={<AccountsTabs current="chart" show={{ chart: can(session, "account.view"), pl: can(session, "report.profit_loss"), bs: can(session, "report.balance_sheet") }} />} actions={<>{can(session, "account.lock_books") && <BooksLock until={b.booksLockedUntil ?? null} />}{can(session, "account.journal.create") && <PostSalariesButton sym={sym} />}{manage && <LedgerEditor />}</>} />
      <DateFilter from={from} to={to} extra={<span className={`ml-auto text-[12.5px] font-medium ${balanced ? "text-accent" : "text-red-700"}`}>{balanced ? "✓ Debits = credits" : `Out by ${fmt(tb.difference, sym)}`}</span>} />
      <div className="overflow-x-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
        <table className="dt">
          <thead><tr><th>Ledger</th><th className="num">Opening</th><th className="num">Debit</th><th className="num">Credit</th><th className="num">Closing</th><th className="w-40" /></tr></thead>
          <tbody>
            {tb.groups.map((g) => (
              <GroupRows key={g.key} g={g} sym={sym} from={from} to={to} editable={editable} manage={manage} pay={pay} />
            ))}
          </tbody>
          <tfoot><tr className="font-semibold"><td>Total (closing)</td><td /><td className="num">{fmt(tb.totalDebit, sym)} Dr</td><td className="num">{fmt(tb.totalCredit, sym)} Cr</td><td className="num">{balanced ? "Balanced" : fmt(tb.difference, sym)}</td><td /></tr></tfoot>
        </table>
      </div>
      <p className="mt-2 text-[11.5px] text-ink-soft">Stock is valued separately (periodic method): opening and closing stock come into the Profit &amp; Loss and the Balance Sheet from the stock ledger, so it is not a line here. Customers, suppliers, cash / bank accounts and expense heads are ledgers automatically.</p>
    </div>
  );
}

function GroupRows({ g, sym, from, to, editable, manage, pay }: { g: Awaited<ReturnType<typeof trialBalance>>["groups"][number]; sym: string; from: string | null; to: string | null; editable: Map<string, EditableLedger>; manage: boolean; pay: boolean }) {
  return (
    <>
      <tr className="bg-zebra"><td colSpan={4} className="font-semibold">{g.name}<span className="ml-2 text-[11px] font-normal uppercase text-ink-soft">{g.nature}</span></td><td className="num font-semibold"><DrCr v={g.total} sym={sym} /></td><td /></tr>
      {g.ledgers.map((l) => (
        <tr key={l.key}>
          <td className="pl-6"><LedgerLink k={l.key} name={l.name} from={from} to={to} href={l.href} />{l.sub && <span className="ml-2 text-[11px] text-ink-soft">{l.sub}</span>}</td>
          <td className="num"><DrCr v={l.opening} sym={sym} /></td>
          <td className="num">{Number(l.debit) ? fmt(l.debit, sym) : ""}</td>
          <td className="num">{Number(l.credit) ? fmt(l.credit, sym) : ""}</td>
          <td className="num font-medium"><DrCr v={l.closing} sym={sym} /></td>
          <td className="whitespace-nowrap text-right"><span className="inline-flex items-center gap-2">{pay && <PayReceive k={l.key} compact />}{manage && editable.has(l.key) && <LedgerEditor ledger={editable.get(l.key)} label="Edit" variant="link" />}</span></td>
        </tr>
      ))}
    </>
  );
}
