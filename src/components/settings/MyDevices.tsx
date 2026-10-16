"use client";
import { DevicesPanel, type DeviceRow } from "@/components/admin/DevicesPanel";
import { removeMyDevice } from "@/lib/services/devices";

export function MyDevices({ devices }: { devices: DeviceRow[] }) {
  return <DevicesPanel devices={devices} onRevoke={(deviceId) => removeMyDevice({ deviceId })} />;
}
