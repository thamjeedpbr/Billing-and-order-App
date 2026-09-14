import { requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { BusinessForm } from "./BusinessForm";

export default async function BusinessSettings() {
  const s = await requirePermission("settings.business");
  const b = s.business!;
  return <div><PageHeader title="Business profile" /><BusinessForm b={{ ...b, enabledModules: b.enabledModules ?? {} }} /></div>;
}
