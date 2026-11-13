import { requirePermission } from "@/lib/auth/session";
import { reportLocations } from "@/lib/reports/sql";
import { ProductImportWizard } from "@/components/products/ProductImportWizard";

/** modules/products.md §Import — /products/import: upload → preview with a check per row → import the valid rows. */
export default async function ProductImportPage() {
  const session = await requirePermission("product.import");
  await requirePermission("product.create");
  const locations = await reportLocations(session);
  return <ProductImportWizard locations={locations} defaultLocationId={session.user.defaultLocationId ?? locations[0]?.id ?? null} />;
}
