import Link from "next/link";
import { LinkButton } from "@/components/ui";
import { AdminHeader, Box } from "@/components/admin/ui";
import { companyCapacity, listPlans } from "@/lib/services/platform";
import { NewBusinessForm } from "@/components/admin/NewBusinessForm";
import { adminEinvWizardChoices } from "@/lib/services/uae-einv-admin";

export const dynamic = "force-dynamic";

export default async function NewBusinessPage() {
  // an installation licensed for N companies offers no form once it holds N (lib/platform/deployment.ts)
  const cap = await companyCapacity();
  if (cap.full) return (
    <div>
      <AdminHeader title="New business" />
      <Box title="Company limit reached" pad>
        <p className="text-[13.5px]">This installation is licensed for {cap.max} compan{cap.max === 1 ? "y" : "ies"} and already has {cap.used}. Ask Quikpair to extend the licence.</p>
        <div className="mt-3"><LinkButton href="/admin/businesses">Back to businesses</LinkButton></div>
      </Box>
    </div>
  );
  const plans = (await listPlans()).filter(({ p }) => p.isActive).map(({ p }) => ({ id: p.id, name: p.name, trialDays: p.trialDays, modules: ((p.features ?? {}) as { modules?: string[] }).modules ?? null, countryId: p.countryId }));
  const note = cap.max == null ? `No company limit${cap.issuedTo ? ` (licence: ${cap.issuedTo})` : ""}.` : `${cap.used} of ${cap.max} companies used.`;
  return (
    <div>
      <Link href="/admin/businesses" className="text-[13px] text-accent hover:underline">‹ Businesses</Link>
      <AdminHeader title="New business" subtitle="A few short steps. Only the business, shop and owner are required." />
      <NewBusinessForm plans={plans} note={note} einv={await adminEinvWizardChoices()} />
    </div>
  );
}
