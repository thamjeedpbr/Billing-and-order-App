import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getScaleDevice } from "@/lib/services/scales";
import { scaleFormOptions } from "../form-options";
import { ScaleDeviceForm } from "@/components/scales/ScaleDeviceForm";

export const dynamic = "force-dynamic";

export default async function EditScalePage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("scales.manage");
  const d = await getScaleDevice(await getDb(), session.business!.id, Number((await params).id) || 0);
  if (!d) notFound();
  const opts = await scaleFormOptions(session);
  return <ScaleDeviceForm device={d} {...opts} />;
}
