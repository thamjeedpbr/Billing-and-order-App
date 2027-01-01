import { requirePermission } from "@/lib/auth/session";
import { listLabelTemplates } from "@/lib/services/labels";
import { scaleBarcodeOf } from "@/lib/barcode/scan-settings";
import { LabelTemplatesManager } from "@/components/products/LabelTemplatesManager";
import { LabelUsesCard } from "@/components/products/LabelUsesCard";
import { labelUsesOf } from "@/lib/label-kinds";
import { LinkButton, PageHeader } from "@/components/ui";

/**
 * Settings › Labels (modules/products.md §Labels): the shop's label templates, how weighing-scale labels are read, and
 * which template the used-phone price tag and the repair sticker print on.
 */
export default async function LabelSettingsPage() {
  const session = await requirePermission("settings.labels");
  const b = session.business!;
  const templates = await listLabelTemplates(session);
  return (
    <div>
      <PageHeader title="Labels" subtitle="Label sizes and what prints on them — used by Products › Print labels"
        actions={<><LinkButton href="/products/labels" variant="secondary">Print labels</LinkButton><LinkButton href="/settings" variant="secondary" hotkey="Esc" data-hotkey="cancel">Back</LinkButton></>} />
      <LabelTemplatesManager templates={templates} scale={scaleBarcodeOf(b.settings as Record<string, unknown> | null)} shop={b.name} sym={b.currencySymbol} />
      <LabelUsesCard uses={labelUsesOf(b.settings)} templates={templates} />
    </div>
  );
}
