import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { taxWords } from "@/lib/tax-system";
import { sellerAddressFor, sellerProblems, zatcaOverview, zatcaSettings } from "@/lib/services/zatca";
import { ZatcaSettingsForm } from "./ZatcaSettingsForm";

/** Settings › ZATCA e-invoicing — Saudi Arabia only (docs/modules/tax-and-invoice-templates.md §ZATCA). */
export default async function ZatcaSettingsPage() {
  const session = await requirePermission("settings.business");
  const b = session.business!;
  if (!taxWords(b).zatca) notFound();
  const z = zatcaSettings(b.settings);
  const view = await zatcaOverview(b.id);
  const seller = { name: b.name, taxNumber1: b.taxNumber1 ?? null };
  // what is still missing before a unit can be set up: for the whole business ("") and for each shop (its own address, else the business's)
  const problemsFor: Record<string, string[]> = { "": sellerProblems(seller, z) };
  for (const l of view.shops) problemsFor[String(l.id)] = sellerProblems(seller, z, sellerAddressFor(z, l.address));
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  return (
    <div>
      <PageHeader title="ZATCA e-invoicing" subtitle="Saudi Arabia — Phase 1 QR on every bill; Phase 2 signs each bill and reports (B2C) or clears (B2B) it with ZATCA." />
      <ZatcaSettingsForm settings={z} problemsFor={problemsFor} vatNumber={b.taxNumber1 ?? ""}
        overview={{ ...view, units: view.units.map((u) => ({ ...u, certExpiresAt: iso(u.certExpiresAt) })),
          recent: view.recent.map((r) => ({ ...r, submitted_at: r.submitted_at ? new Date(r.submitted_at).toISOString() : null })) }} />
    </div>
  );
}
