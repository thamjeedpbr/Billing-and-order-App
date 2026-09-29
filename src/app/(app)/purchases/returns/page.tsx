import { ReturnsListPage } from "@/components/tables/ReturnsListPage";
import type { SP } from "@/components/crud/SimpleCrudPage";

export default function PurchaseReturnsPage({ searchParams }: { searchParams: SP }) {
  return <ReturnsListPage kind="purchase_return" searchParams={searchParams} />;
}
