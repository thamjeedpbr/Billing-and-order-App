import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { sql } from "drizzle-orm";
import { scaleBarcodeOf } from "@/lib/barcode/scan-settings";
import { scaleModuleOf } from "@/lib/scales/types";
import { PageHeader } from "@/components/ui";
import { ScalesTabs } from "@/components/scales/ScalesTabs";
import { ScaleBarcodeCard } from "@/components/scales/ScaleBarcodeCard";
import { ScaleModuleForm } from "@/components/scales/ScaleModuleForm";
import { saveScaleBarcodeFromScalesAction } from "../actions";

export const dynamic = "force-dynamic";

/** docs/35 — the barcode the scales print (read at the counter), the first scale code, automatic sending. */
export default async function ScaleSettingsPage() {
  const session = await requirePermission("scales.manage");
  // read fresh: the session's copy of the settings may be older than a save a moment ago
  const [b] = await (await getDb()).execute<{ settings: Record<string, unknown> | null }>(sql`select settings from businesses where id = ${session.business!.id}`);
  return (
    <div className="flex max-w-[900px] flex-col gap-3">
      <PageHeader title="Scale settings" subtitle="How scale labels are read, scale codes, automatic sending" tabs={<ScalesTabs value="settings" canManage />} />
      <ScaleBarcodeCard scale={scaleBarcodeOf(b?.settings)} save={saveScaleBarcodeFromScalesAction} />
      <ScaleModuleForm value={scaleModuleOf(b?.settings)} />
    </div>
  );
}
