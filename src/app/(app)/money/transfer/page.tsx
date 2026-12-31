import { requirePermission } from "@/lib/auth/session";
import { transferPage } from "@/lib/services/transfers";
import { TransferMoney } from "@/components/money/TransferMoney";
import { EmptyState, LinkButton, PageHeader } from "@/components/ui";
import type { SPRec } from "@/lib/list-params";

/** Money between accounts with the reason for it (docs/modules/payments.md §3e, docs/mockups/daily-money-report.html). `?branch=` = the branch it is done for. */
export default async function Page({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("payment.create");
  const sp = await searchParams;
  const v = await transferPage(session, typeof sp.branch === "string" ? Number(sp.branch) || null : null);
  return (
    <div>
      <PageHeader title="Transfer money" back={{ href: "/dashboard", label: "Home" }} desc="Move money between accounts, send it to another branch, correct a balance or pay a profit share." />
      {!v ? <EmptyState title="No branch is set for you" hint="Ask the owner to give your user a branch under Settings, Users." action={<LinkButton href="/dashboard">Back</LinkButton>} /> : <TransferMoney key={v.branchId} {...v} />}
    </div>
  );
}
