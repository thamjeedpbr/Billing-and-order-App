import { can, requirePermission } from "@/lib/auth/session";
import { seesBranchOverview } from "@/lib/services/branches";
import { branchTargets, canSetTimeTargets, targetMonths, thisMonth } from "@/lib/services/branch-targets";
import { targetMetricsOn } from "@/lib/branch-targets";
import { EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { RepairTimeTargetsForm } from "@/components/settings/RepairTimeTargetsForm";
import { repairSettings } from "@/lib/services/repair-settings";
import { canSeeRepairReports } from "@/lib/services/reports/repair";
import { BranchTargetsForm } from "@/components/settings/BranchTargetsForm";

/** What each branch should reach in a month (docs/mockups/branch-targets.html › Set targets). */
export default async function Page() {
  const session = await requirePermission("location.targets");
  const branches = await branchTargets(session);
  const back = can(session, "settings.locations") ? { href: "/settings/locations", label: "Locations" } : undefined;
  return (
    <div>
      <PageHeader title="Branch targets" desc="What each branch should reach in a month." back={back}
        actions={seesBranchOverview(session) && <LinkButton href="/reports/branches">Branch reports</LinkButton>} />
      {branches.length === 0 ? <EmptyState title="No branches to set targets for" /> : (
        <BranchTargetsForm branches={branches.map((b) => ({ id: Number(b.id), name: b.name, targets: b.targets }))} metrics={targetMetricsOn(session.business!.enabledModules)}
          months={targetMonths(session)} now={thisMonth(session)} sym={session.business!.currencySymbol} />
      )}
      {canSetTimeTargets(session) && <RepairTimeTargetsForm initial={repairSettings(session.business!.settings).timeTargets} reportHref={canSeeRepairReports(session) ? "/reports/repair-time" : null} />}
    </div>
  );
}
