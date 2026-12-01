import { requirePermission } from "@/lib/auth/session";
import { scaleFormOptions } from "../form-options";
import { ScaleDeviceForm } from "@/components/scales/ScaleDeviceForm";

export const dynamic = "force-dynamic";

export default async function NewScalePage() {
  const session = await requirePermission("scales.manage");
  const opts = await scaleFormOptions(session);
  return <ScaleDeviceForm device={null} {...opts} />;
}
