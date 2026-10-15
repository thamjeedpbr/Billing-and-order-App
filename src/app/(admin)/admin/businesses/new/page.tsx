import { PageHeader } from "@/components/ui";
import { listPlans } from "@/lib/services/platform";
import { NewBusinessForm } from "@/components/admin/NewBusinessForm";

export const dynamic = "force-dynamic";

export default async function NewBusinessPage() {
  const plans = (await listPlans()).filter(({ p }) => p.isActive).map(({ p }) => ({ id: p.id, name: p.name, trialDays: p.trialDays }));
  return <div><PageHeader title="New business" subtitle="Creates the business, its first shop and the owner's login" /><NewBusinessForm plans={plans} /></div>;
}
