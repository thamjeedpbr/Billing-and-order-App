import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { PageHeader } from "@/components/ui";
import { usedDeviceSettings } from "@/lib/services/used-devices-config";
import { typeCounts } from "@/lib/services/used-devices";
import { UsedDeviceSettingsForm } from "@/components/used-devices/SettingsForm";

/** Settings › Used devices (modules/used-devices.md §8). Stored in businesses.settings.used_devices. */
export default async function UsedDeviceSettingsPage() {
  const session = await requirePermission("used_devices.settings");
  const counts = await typeCounts(await getDb(), session);
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Used devices settings" subtitle="What you buy, and how devices are checked, graded and priced" />
      <UsedDeviceSettingsForm initial={usedDeviceSettings(session.business!.settings)} typeCounts={counts} />
    </div>
  );
}
