import { HubDeviceScreen } from "@/components/desktop/HubDeviceScreen";

/**
 * What a device on the shop Wi-Fi sees while the shop PC is waiting to approve it, or after it was turned off
 * (docs/18 §7h). The shop PC's proxy shows this page instead of any other; it asks /api/hub/me and goes on by itself.
 */
export const dynamic = "force-dynamic";
export const metadata = { title: "Shop PC" };
export default function HubDevicePage() {
  return <HubDeviceScreen />;
}
