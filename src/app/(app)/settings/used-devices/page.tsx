import { requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { usedDeviceSettings } from "@/lib/services/used-devices-config";
import { UsedDeviceSettingsForm } from "@/components/used-devices/SettingsForm";

/** Settings › Used devices (modules/used-devices.md §8). Stored in businesses.settings.used_devices. */
export default async function UsedDeviceSettingsPage() {
  const session = await requirePermission("used_devices.settings");
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Used phones settings" subtitle="How phones are bought, graded and priced" />
      <UsedDeviceSettingsForm initial={usedDeviceSettings(session.business!.settings)} />
    </div>
  );
}
