import { can, requirePermission } from "@/lib/auth/session";
import { branchAccountsPage } from "@/lib/services/branch-accounts";
import { BranchAccountsForm } from "@/components/settings/BranchAccountsForm";
import { EmptyState, LinkButton, PageHeader } from "@/components/ui";

/** Which ways of paying a branch uses and where the money goes (docs/mockups/branch-payment-accounts.html). */
export default async function Page() {
  const session = await requirePermission("account.methods.manage");
  const v = await branchAccountsPage(session);
  return (
    <div>
      <PageHeader title="Branch payment accounts" phoneTitle="Branch accounts" desc="Choose where each branch's money goes: the master accounts, or its own." back={{ href: "/settings", label: "Settings" }}
        actions={can(session, "account.view") && <LinkButton href="/payments/accounts">Payment accounts</LinkButton>} />
      {!v.branches.length || !v.methods.length ? <EmptyState title={v.methods.length ? "No branches to set up" : "Add a payment method first"} /> : <BranchAccountsForm {...v} />}
    </div>
  );
}
