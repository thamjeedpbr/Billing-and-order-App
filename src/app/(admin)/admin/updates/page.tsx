import { AppUpdates } from "@/components/admin/AppUpdates";
import { updatesView } from "@/lib/services/app-updates";

export const dynamic = "force-dynamic";

/** Super admin › Updates: update this VPS from GitHub (deploy/vps/UPDATES.md, mock-up docs/mockups/super-admin-updates.html). */
export default async function UpdatesPage() {
  return <AppUpdates initial={await updatesView()} />;
}
