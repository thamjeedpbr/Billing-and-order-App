import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { PageHeader } from "@/components/ui";
import { taxWords } from "@/lib/tax-system";
import { stateCode, stateLabel, validGstin } from "@/lib/gst/states";
import { einvoiceOverview, einvoiceSettings } from "@/lib/services/einvoice";
import { EinvoiceSettingsForm } from "./EinvoiceSettingsForm";

/** Settings › GST e-invoice & e-way bill — India only (docs/modules/tax-and-invoice-templates.md §India e-invoice). */
export default async function EinvoiceSettingsPage() {
  const session = await requirePermission("settings.business");
  const b = session.business!;
  if (!taxWords(b).india) notFound();
  const db = await getDb();
  const locs = await db.select({ id: s.locations.id, name: s.locations.name, state: s.locations.state, stateCode: s.locations.stateCode, zip: s.locations.zipCode, city: s.locations.city, line1: s.locations.addressLine1 })
    .from(s.locations).where(eq(s.locations.businessId, b.id));
  const gstin = (b.taxNumber1 ?? "").toUpperCase();
  const home = validGstin(gstin) ? gstin.slice(0, 2) : null;
  const locations = locs.map((l) => {
    const code = stateCode(l.stateCode) ?? stateCode(l.state);
    const problems: string[] = [];
    if (!code) problems.push("no GST state");
    else if (home && code !== home) problems.push(`state ${code} is not the GSTIN's state ${home}`);
    if (!/^[1-9]\d{5}$/.test((l.zip ?? "").trim())) problems.push("no 6-digit PIN");
    if (!l.line1) problems.push("no address");
    if (!l.city) problems.push("no city");
    return { id: l.id, name: l.name, state: code ? `${code} ${stateLabel(code) ?? ""}`.trim() : null, problems };
  });
  const s0 = einvoiceSettings(b.settings);
  return (
    <div>
      <PageHeader title="GST e-invoice & e-way bill" subtitle="India — IRN and signed QR from the IRP for B2B, export and SEZ bills; e-way bills for goods moved above the limit." />
      <EinvoiceSettingsForm
        settings={{ ...s0, clientSecretSealed: "", passwordSealed: "" }} hasSecret={!!s0.clientSecretSealed} hasPassword={!!s0.passwordSealed}
        gstin={gstin} gstinOk={validGstin(gstin)} locations={locations} overview={await einvoiceOverview(b.id)} />
    </div>
  );
}
