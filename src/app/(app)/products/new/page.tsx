import { requirePermission } from "@/lib/auth/session";
import { productFormOptions } from "@/lib/services/products";
import { ProductForm } from "@/components/products/ProductForm";

export default async function NewProduct({ searchParams }: { searchParams: Promise<{ barcode?: string }> }) {
  const session = await requirePermission("product.create");
  const opts = await productFormOptions(session);
  // ?barcode=… (e.g. a scan that found nothing on a purchase): the form opens with the code looked up
  const code = (await searchParams).barcode?.trim().slice(0, 64) || null;
  return <ProductForm id={null} initial={null} opts={opts} barcode={code} />;
}
