import { notFound } from "next/navigation";
import { and, eq, isNull } from "drizzle-orm";
import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { PageHeader } from "@/components/ui";
import { taxWords } from "@/lib/tax-system";
import { uaeSettings } from "@/lib/uae/settings";
import { validTrn } from "@/lib/uae/pint-ae";
import { emirateOf } from "@/lib/services/reports/vat";
import { UaeSettingsForm } from "./UaeSettingsForm";
import { AspSettingsForm } from "./AspSettingsForm";
import { aspConfig } from "@/lib/uae/asp";
import { aspOverview } from "@/lib/services/asp";
import { companyEinvView } from "@/lib/services/uae-einv";
import { ProviderCard } from "./ProviderCard";
import { SendScheduleCard } from "@/components/einv/SendScheduleCard";
import { sendScheduleOf } from "@/lib/einv/send-schedule";

/** Settings › UAE VAT & e-invoicing — UAE only (docs/modules/tax-and-invoice-templates.md §UAE). */
export default async function UaeSettingsPage() {
  const session = await requirePermission("settings.business");
  const b = session.business!;
  if (!taxWords(b).uae) notFound();
  const einv = await companyEinvView(b);
  const locs = await (await getDb()).select({ id: s.locations.id, name: s.locations.name, state: s.locations.state }).from(s.locations)
    .where(and(eq(s.locations.businessId, b.id), isNull(s.locations.deletedAt))).orderBy(s.locations.id);
  return (
    <div>
      <PageHeader title="UAE VAT & e-invoicing" subtitle="VAT 201 by emirate, reverse charge, and PINT AE e-invoices for your service provider." />
      <UaeSettingsForm settings={uaeSettings(b.settings)} currency={b.currencyCode || "AED"} trn={b.taxNumber1 ?? ""} trnOk={validTrn(b.taxNumber1)}
        locations={locs.map((l) => ({ id: l.id, name: l.name, state: l.state, emirate: emirateOf(l.state)?.name ?? null }))} />
      {/* docs/37 §12: once Quikpair has chosen where this company's e-invoices go, that card replaces the hand set-up */}
      {einv ? <ProviderCard v={einv} />
        : <AspSettingsForm config={(({ secretSealed, ...c }) => ({ ...c, hasSecret: !!secretSealed }))(aspConfig(b.settings))} counts={await aspOverview(b.id)} />}
      <div className="mt-3 grid items-start gap-3 lg:grid-cols-2"><SendScheduleCard kind="uae" schedule={sendScheduleOf(b.settings, "uae")} /></div>
    </div>
  );
}
