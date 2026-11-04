import { notFound } from "next/navigation";
import Link from "next/link";
import { AdminHeader } from "@/components/admin/ui";
import { getPlan } from "@/lib/services/platform";
import { PlanForm } from "@/components/admin/PlanForm";
import { requireSuperAdmin } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function PlanPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSuperAdmin();
  const { id } = await params;
  const plan = id === "new" ? null : await getPlan(Number(id));
  if (id !== "new" && !plan) notFound();
  return <div><Link href="/admin/plans" className="text-[13px] text-accent hover:underline">‹ Plans</Link><AdminHeader title={plan ? `Plan: ${plan.name}` : "New plan"} subtitle="Price, what it includes, and how its desktop licences renew" /><PlanForm plan={plan} /></div>;
}
