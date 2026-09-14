import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getProduct, productFormOptions } from "@/lib/services/products";
import { PageHeader } from "@/components/ui";
import { ProductForm } from "@/components/products/ProductForm";

export default async function EditProduct({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("product.update");
  const p = await getProduct(session, Number(id));
  if (!p) notFound();
  const opts = await productFormOptions(session.business!.id);
  return <div><PageHeader title={`Edit ${p.name}`} /><ProductForm id={p.id} initial={p as never} opts={opts} /></div>;
}
