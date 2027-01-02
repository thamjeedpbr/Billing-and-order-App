import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getProduct, productFormOptions } from "@/lib/services/products";
import { pastReceipts } from "@/lib/services/product-past-stock";
import { isOnMenu } from "@/lib/services/qr-menu";
import { getDb } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";
import { ProductForm } from "@/components/products/ProductForm";

export default async function EditProduct({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("product.update");
  const p = await getProduct(session, Number(id));
  if (!p) notFound();
  const opts = await productFormOptions(session, { stockFromId: p.stockFromVariationId });
  // the cost never reaches the browser of someone who may not see it
  const initial = opts.showCost ? p : { ...p, variations: p.variations.map((v) => ({ ...v, purchasePriceExc: "", purchasePriceInc: "" })) };
  const qrMenuOn = opts.qrMenu && (await isOnMenu(session, p.id));
  const past = p.manageStock ? undefined : await pastReceipts(await getDb(), session.business!.id, p.id);
  return <ProductForm id={p.id} initial={{ ...initial, qrMenuOn } as never} opts={{ ...opts, pastReceipts: past, pictures: !isDesktop() }} />;
}
