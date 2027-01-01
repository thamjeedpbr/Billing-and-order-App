import { ForbiddenError, requireSession } from "@/lib/auth/session";
import { EmptyState, PageHeader } from "@/components/ui";
import { Rows } from "@/components/settings/SettingRows";
import { StaffPush } from "@/components/settings/StaffPush";
import { androidPush, pushKeys } from "@/lib/services/push";
import { repairScope } from "@/lib/services/repair";

/** Settings › Repair alerts on this device: each person switches on their own phone (modules/repair.md §Phone alerts). */
export default async function RepairAlertsPage() {
  const session = await requireSession();
  if (repairScope(session) === "none") throw new ForbiddenError("repair.view_own");
  const keys = session.impersonatedBy ? null : await pushKeys();
  return (
    <div>
      <PageHeader title="Repair alerts" subtitle="On this phone, tablet or PC" back={{ href: "/settings", label: "Settings" }} />
      {keys ? <div className="max-w-[640px]"><Rows><StaffPush vapid={keys.publicKey} app={await androidPush()} kind="repairs" /></Rows></div>
        : <EmptyState title="Not available here" hint={session.impersonatedBy ? "Each person switches this on for themselves, on their own phone." : "Open the website on your phone, sign in, and switch it on there."} />}
    </div>
  );
}
