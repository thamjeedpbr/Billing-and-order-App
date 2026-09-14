import { requirePermission } from "@/lib/auth/session";
import { productFormOptions } from "@/lib/services/products";
import { PageHeader } from "@/components/ui";
import { ProductForm } from "@/components/products/ProductForm";

export default async function NewProduct() {
  const session = await requirePermission("product.create");
  const opts = await productFormOptions(session.business!.id);
  return <div><PageHeader title="New product" /><ProductForm id={null} initial={null} opts={opts} /></div>;
}
