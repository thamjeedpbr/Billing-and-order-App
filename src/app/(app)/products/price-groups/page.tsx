import { SimpleCrudPage, type SP } from "@/components/crud/SimpleCrudPage";
import { ProductTabs } from "@/components/products/ProductTabs";
export default function Page({ searchParams }: { searchParams: SP }) {
  return <SimpleCrudPage cfgKey="price-groups" path="/products/price-groups" searchParams={searchParams} tabs={<ProductTabs current="/products/price-groups" />} />;
}
