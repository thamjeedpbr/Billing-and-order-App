"use client";
import { DevicesPanel, type DeviceRow, type KeyRow } from "./DevicesPanel";
import { createKeyAdmin, revokeDeviceAdmin, revokeKeyAdmin } from "@/lib/services/platform";

/** Super admin › business: its PCs and activation keys (docs/19 §9). */
export function AdminDevices({ businessId, devices, keys }: { businessId: number; devices: DeviceRow[]; keys: KeyRow[] }) {
  return <DevicesPanel devices={devices} keys={keys}
    onRevoke={(deviceId) => revokeDeviceAdmin({ businessId, deviceId })}
    onCreateKey={(i) => createKeyAdmin({ businessId, ...i })}
    onRevokeKey={(keyId) => revokeKeyAdmin({ businessId, keyId })} />;
}
