import { Card, LinkButton, PageHeader } from "@/components/ui";
import { companyCapacity, listPlans } from "@/lib/services/platform";
import { NewBusinessForm } from "@/components/admin/NewBusinessForm";

export const dynamic = "force-dynamic";

export default async function NewBusinessPage() {
  // an installation licensed for N companies offers no form once it holds N (lib/platform/deployment.ts)
  const cap = await companyCapacity();
  if (cap.full) return (
    <div>
      <PageHeader title="New business" />
      <Card className="flex flex-col gap-2">
        <h2 className="font-bold">Company limit reached</h2>
        <p className="text-[13px]">This installation is licensed for {cap.max} compan{cap.max === 1 ? "y" : "ies"} and already has {cap.used}. Ask Quikpair to extend the licence.</p>
        <div><LinkButton href="/admin/businesses">Back to businesses</LinkButton></div>
      </Card>
    </div>
  );
  const plans = (await listPlans()).filter(({ p }) => p.isActive).map(({ p }) => ({ id: p.id, name: p.name, trialDays: p.trialDays }));
  return <div><PageHeader title="New business" subtitle="Creates the business, its first shop and the owner's login" /><NewBusinessForm plans={plans} /></div>;
}
