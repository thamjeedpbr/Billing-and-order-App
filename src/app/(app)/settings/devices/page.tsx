import { requirePermission } from "@/lib/auth/session";
import { Alert, PageHeader } from "@/components/ui";
import { isDesktop } from "@/lib/runtime";
import { MyDevices } from "@/components/settings/MyDevices";

/** Settings › Devices: this business's activated desktop PCs (docs/19 §9). Website only. */
export const dynamic = "force-dynamic";
export default async function DevicesPage() {
  const session = await requirePermission("settings.business");
  if (isDesktop()) return <div><PageHeader title="Devices" /><Alert tone="info">Manage your PCs from the website: Settings › Devices.</Alert></div>;
  const { devicesOf } = await import("@/lib/services/licensing");
  return <div><PageHeader title="Devices" subtitle="Desktop PCs activated for this business — remove a lost or replaced one to free its slot" /><MyDevices devices={await devicesOf(session.business!.id)} /></div>;
}
