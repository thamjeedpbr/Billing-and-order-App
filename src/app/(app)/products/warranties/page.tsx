import { SimpleCrudPage, type SP } from "@/components/crud/SimpleCrudPage";
import { ProductTabs } from "@/components/products/ProductTabs";
export default function Page({ searchParams }: { searchParams: SP }) {
  return <SimpleCrudPage cfgKey="warranties" path="/products/warranties" searchParams={searchParams} tabs={<ProductTabs current="/products/warranties" />} />;
}
