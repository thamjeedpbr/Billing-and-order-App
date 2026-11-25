import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { taxWords } from "@/lib/tax-system";
import { sellerProblems, zatcaOverview, zatcaSettings } from "@/lib/services/zatca";
import { ZatcaSettingsForm } from "./ZatcaSettingsForm";

/** Settings › ZATCA e-invoicing — Saudi Arabia only (docs/modules/tax-and-invoice-templates.md §ZATCA). */
export default async function ZatcaSettingsPage() {
  const session = await requirePermission("settings.business");
  const b = session.business!;
  if (!taxWords(b).zatca) notFound();
  const z = zatcaSettings(b.settings);
  const view = await zatcaOverview(b.id);
  return (
    <div>
      <PageHeader title="ZATCA e-invoicing" subtitle="Saudi Arabia — Phase 1 QR on every bill; Phase 2 signs each bill and reports (B2C) or clears (B2B) it with ZATCA." />
      <ZatcaSettingsForm settings={z} problems={sellerProblems({ name: b.name, taxNumber1: b.taxNumber1 ?? null }, z)} vatNumber={b.taxNumber1 ?? ""}
        overview={{ ...view, unit: view.unit ? { ...view.unit, certExpiresAt: view.unit.certExpiresAt?.toISOString() ?? null, updatedAt: view.unit.updatedAt?.toISOString() ?? null } : null,
          recent: view.recent.map((r) => ({ ...r, submitted_at: r.submitted_at ? new Date(r.submitted_at).toISOString() : null })) }} />
    </div>
  );
}
