import { ReturnsListPage } from "@/components/tables/ReturnsListPage";
import type { SP } from "@/components/crud/SimpleCrudPage";

export default function SalesReturnsPage({ searchParams }: { searchParams: SP }) {
  return <ReturnsListPage kind="sale_return" searchParams={searchParams} />;
}
