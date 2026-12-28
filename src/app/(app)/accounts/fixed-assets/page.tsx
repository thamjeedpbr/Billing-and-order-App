import Link from "next/link";
import { can, requirePermission } from "@/lib/auth/session";
import { EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { AccountsTabs, ledgerHref } from "@/components/accounts/AccountsChrome";
import { AssetEditor } from "@/components/accounts/AssetEditor";
import { fixedAssets, type AssetRow } from "@/lib/services/fixed-assets";
import { seesAllBranches } from "@/lib/auth/locations";
import { AllBranchesOnly } from "@/components/accounts/AllBranchesOnly";

const plain = (v: string | null) => String(Number(v ?? 0));
const method = (a: AssetRow) => a.method === "straight" ? `Equal, ${plain(a.lifeYears)} ${Number(a.lifeYears) === 1 ? "year" : "years"}` : a.method === "reducing" ? `${plain(a.yearlyRate)}% a year, reducing` : a.method === "none" ? "Keeps its value" : null;

/** Fixed assets (modules/accounting.md): what the shop owns, how each loses value, and its value now. */
export default async function FixedAssetsPage() {
  const session = await requirePermission("account.view");
  if (!seesAllBranches(session)) return <AllBranchesOnly title="Fixed assets" />;
  const r = await fixedAssets(session);
  const sym = session.business!.currencySymbol;
  const edit = can(session, "account.chart.manage");
  const form = { types: r.types, sym, fyStartMonth: r.fyStartMonth, today: r.today, here: r.here };
  const total = (label: string, v: string) => <div className="min-w-0 flex-1 px-4 py-2.5"><div className="text-[12px] text-ink-soft">{label}</div><div className="truncate text-[17px] font-semibold tabular-nums">{fmt(v, sym)}</div></div>;
  return (
    <div>
      <PageHeader title="Fixed assets" subtitle={r.postedUpto ? `depreciation posted up to ${fmtDate(r.postedUpto)}` : undefined}
        tabs={<AccountsTabs current="fa" show={{ chart: true, pl: can(session, "report.profit_loss"), bs: can(session, "report.balance_sheet") }} />}
        actions={<>{edit && <AssetEditor {...form} label="Add an older asset" />}{can(session, "expense.create") && <LinkButton href="/expenses/buy-asset" variant="primary" hotkey="F2" data-hotkey="new">Buy an asset</LinkButton>}</>} />
      {r.rows.length > 0 && <div className="mb-3 flex divide-x divide-line-soft rounded-lg border border-line bg-white max-sm:flex-col max-sm:divide-x-0 max-sm:divide-y">{total("Bought for", r.total.cost)}{total("Depreciation so far", r.total.soFar)}{total("Value now", r.total.value)}</div>}
      {r.skipped.length > 0 && <p className="mb-3 rounded-lg border border-line bg-brand-soft px-3 py-2 text-[13px]">No depreciation is posted for {r.skipped.join(", ")}, because the books are locked there. The months after are worked out from the value that is left. To post {r.skipped.length === 1 ? "it" : "them"} anyway, unlock the period, then choose Edit › Work it out again from the start.</p>}
      {r.rows.length === 0 ? <EmptyState title="No assets yet" hint="Buy an asset and it is listed here by itself. For something you had before using the app, use Add an older asset." /> : (
        <div className="overflow-x-auto">
          <table className="dt w-full">
            <thead><tr><th>Asset</th><th>Bought</th><th>How it loses value</th><th className="num">Cost</th><th className="num">This month</th><th className="num">Value now</th><th /></tr></thead>
            <tbody>{r.rows.map((a) => (
              <tr key={a.id}>
                <td><div className="font-medium">{a.documentId ? <Link href={`/expenses/${a.documentId}`} className="text-brand hover:underline">{a.name}</Link> : a.name}</div><Link href={ledgerHref(`ledger:${a.ledgerId}`)} className="text-[12px] text-ink-soft hover:underline">{a.type}</Link></td>
                <td className="whitespace-nowrap">{fmtDate(a.boughtOn)}</td>
                <td>{method(a) ?? <span className="text-ink-soft">Not chosen yet</span>}</td>
                <td className="num">{fmt(a.cost, sym)}</td>
                <td className="num">{Number(a.thisMonth) ? fmt(a.thisMonth, sym) : "—"}</td>
                <td className="amt">{fmt(a.value, sym)}</td>
                <td className="text-right">{edit && <AssetEditor {...form} asset={a} label={a.method ? "Edit" : "Set depreciation"} />}</td>
              </tr>))}</tbody>
          </table>
        </div>
      )}
      {r.differs.map((d) => <p key={d.name} className="mt-2 text-[12.5px] text-ink-soft">{d.name} is {fmt(d.books, sym)} in the books and {fmt(d.list, sym)} on this list. Add the missing asset here, or correct the opening balance of {d.name} in the <Link href="/accounts" className="text-brand hover:underline">chart of accounts</Link>.</p>)}
      <p className="mt-2 text-[11.5px] text-ink-soft">Each month&apos;s depreciation is posted when the month is over: a cost in Profit &amp; Loss and a lower asset value on the Balance Sheet. No cash moves.{!r.here && " The website posts it for this business, and it reaches this PC with the next sync."}</p>
    </div>
  );
}
