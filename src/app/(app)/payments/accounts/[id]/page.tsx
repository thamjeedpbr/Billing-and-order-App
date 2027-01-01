import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { paymentAccountStatement } from "@/lib/services/account-statement";
import { Badge, LinkButton, RecordHeader, Stat } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { PAGE_SIZE, str } from "@/lib/list-params";
import { fmtDate } from "@/lib/format";
import { accountStatementPage } from "@/lib/services/list-actions";
import { AccountStatementView } from "@/components/payments/AccountStatementView";

export default async function AccountDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: SP;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const session = await requirePermission("account.view");

  const from = str(sp, "from");
  const to = str(sp, "to");

  let statement;
  try {
    // page 1 only (the latest entries); the grid loads older ones as you scroll. Totals are the whole period's.
    statement = await paymentAccountStatement(session, Number(id), { from, to, page: { page: 1, size: PAGE_SIZE, newest: true } });
  } catch {
    notFound();
  }

  const { account, opening, closing, totalIn, totalOut, rows, total } = statement;
  const sym = session.business!.currencySymbol;
  const isPositive = Number(closing) >= 0;

  return (
    <div className="flex flex-col gap-4">
      <RecordHeader
        backHref="/payments/accounts"
        title={account.name}
        code={account.accountNumber ? `A/C #${account.accountNumber}` : undefined}
        meta={
          <>
            {account.bankName && <span>{account.bankName}</span>}
            {account.ifsc && <span> · IFSC: {account.ifsc}</span>}
            {account.upiId && <span> · UPI: {account.upiId}</span>}
            {account.locationName && <span> · Location: {account.locationName}</span>}
          </>
        }
        pills={
          <>
            {account.accountTypeName && <Badge tone="blue">{account.accountTypeName}</Badge>}
            {account.isClosed ? <Badge tone="red">Closed</Badge> : <Badge tone="green">Active</Badge>}
          </>
        }
        actions={
          <div className="flex gap-2">
            <LinkButton href={`/payments/accounts?edit=${account.id}`} variant="secondary">
              Edit Account
            </LinkButton>
            <LinkButton href="/payments/accounts" variant="ghost">
              All Accounts
            </LinkButton>
          </div>
        }
      />

      {/* KPI Stats */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label={to ? `Balance on ${fmtDate(to)}` : "Current Balance"}
          value={fmt(closing, sym)}
          tone={isPositive ? "green" : "red"}
          hint={isPositive ? "Net in account" : "Overdrawn"}
        />
        <Stat
          label="Total Inflow"
          value={fmt(totalIn, sym)}
          tone="green"
          hint={from || to ? "in these dates" : "Receipts & deposits"}
        />
        <Stat
          label="Total Outflow"
          value={fmt(totalOut, sym)}
          tone="red"
          hint={from || to ? "in these dates" : "Payments & expenses"}
        />
        <Stat
          label={from ? `Balance before ${fmtDate(from)}` : "Opening Balance"}
          value={fmt(opening, sym)}
          hint={from ? "start of these dates" : account.openingDate ? `Opened ${account.openingDate}` : undefined}
        />
      </div>

      {/* Statement view */}
      <AccountStatementView
        initial={{ rows: [...rows].reverse(), total, page: 1, pageSize: PAGE_SIZE }}
        loadMore={accountStatementPage.bind(null, account.id, { from, to })}
        opening={opening}
        closing={closing}
        totalIn={totalIn}
        totalOut={totalOut}
        sym={sym}
        from={from}
        to={to}
        accountPath={`/payments/accounts/${account.id}`}
        printPath={`/print/account/${account.id}`}
      />
    </div>
  );
}
