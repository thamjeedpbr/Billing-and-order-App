import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requirePermission } from "@/lib/auth/session";
import { str, type SPRec } from "@/lib/list-params";
import { resolveRange } from "@/lib/reports/range";
import { PageHeader } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { DateFilter, DrCr, PayReceive } from "@/components/accounts/AccountsChrome";
import { describeLedgers, ledgerStatement } from "@/lib/services/gl";
import { groupOf } from "@/lib/accounts/chart";
import { seesAllBranches } from "@/lib/auth/locations";
import { AllBranchesOnly } from "@/components/accounts/AllBranchesOnly";
import { LedgerLines } from "@/components/accounts/LedgerLines";
import { ledgerLinesPage } from "@/lib/services/list-actions";

const PAGE = 100; // = list-actions ledgerLinesPage

/** Any ledger's statement: opening, entries with running balance (Dr / Cr), closing. */
export default async function LedgerPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("account.view");
  if (!seesAllBranches(session)) return <AllBranchesOnly title="Ledger" />;
  const sp = await searchParams;
  const key = str(sp, "key"); if (!key) notFound();
  const b = session.business!;
  const fy = resolveRange({}, b.timeZone ?? "Asia/Kolkata", b.fyStartMonth ?? 4, "fy");
  const from = str(sp, "from") || fy.from || null, to = str(sp, "to") || fy.to || null;
  // page 1 here, the rest as the list scrolls (ledgerLinesPage): a busy ledger has tens of thousands of entries a year
  const [info, st] = await Promise.all([describeLedgers(session, [key]), ledgerStatement(session, key, { from, to }, { page: 1, size: PAGE })]);
  const i = info.get(key.replace(/:[cs]$/, ""));
  const sym = b.currencySymbol;
  return (
    <div>
      <PageHeader title={i?.name ?? key} subtitle={`${groupOf(i?.group ?? "")?.name ?? ""} · ledger statement`} actions={<span className="flex items-center gap-3">{can(session, "payment.create") && <PayReceive k={key} />}<Link href={`/accounts?from=${from ?? ""}&to=${to ?? ""}`} className="text-[12.5px] font-medium text-brand hover:underline">← Chart of accounts</Link></span>} />
      <DateFilter from={from} to={to} extra={<input type="hidden" name="key" value={key} />} />
      {/* opening and closing for the whole window; the entries come a page at a time, each balance carried on */}
      <div className="mb-2 grid grid-cols-2 gap-2 rounded-md border border-line bg-white px-3 py-2 text-[13px] shadow-[var(--shadow)] sm:grid-cols-4">
        <div><div className="text-[11.5px] text-ink-soft">Opening balance</div><div className="font-semibold"><DrCr v={st.opening} sym={sym} /></div></div>
        <div><div className="text-[11.5px] text-ink-soft">Debit</div><div className="font-semibold tabular-nums">{fmt(st.debit, sym)}</div></div>
        <div><div className="text-[11.5px] text-ink-soft">Credit</div><div className="font-semibold tabular-nums">{fmt(st.credit, sym)}</div></div>
        <div><div className="text-[11.5px] text-ink-soft">Closing balance · {st.total.toLocaleString("en-IN")} {st.total === 1 ? "entry" : "entries"}</div><div className="font-semibold"><DrCr v={st.closing} sym={sym} /></div></div>
      </div>
      <LedgerLines key={`${key}|${from}|${to}`} initial={{ rows: st.lines, total: st.total, page: 1, pageSize: PAGE }} loadMore={ledgerLinesPage.bind(null, key, { from, to })} sym={sym} />
    </div>
  );
}
