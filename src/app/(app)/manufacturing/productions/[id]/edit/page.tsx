import { notFound, redirect } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getProduction, manufacturingOptions } from "@/lib/services/manufacturing";
import { ProductionForm } from "@/components/manufacturing/ProductionForm";

export default async function EditProduction({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("manufacturing.production.update");
  const { id } = await params;
  const [doc, opts] = await Promise.all([getProduction(Number(id), session), manufacturingOptions(session)]);
  if (!doc) notFound();
  if (doc.status !== "draft") redirect(`/manufacturing/productions/${id}`);
  return <ProductionForm opts={opts} initial={doc} />;
}
