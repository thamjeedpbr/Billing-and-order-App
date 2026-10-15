import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { getPlan } from "@/lib/services/platform";
import { PlanForm } from "@/components/admin/PlanForm";
import { requireSuperAdmin } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function PlanPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSuperAdmin();
  const { id } = await params;
  const plan = id === "new" ? null : await getPlan(Number(id));
  if (id !== "new" && !plan) notFound();
  return <div><PageHeader title={plan ? `Plan: ${plan.name}` : "New plan"} /><PlanForm plan={plan} /></div>;
}
