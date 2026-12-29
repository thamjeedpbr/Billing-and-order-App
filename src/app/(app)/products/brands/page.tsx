import { SimpleCrudPage, type SP } from "@/components/crud/SimpleCrudPage";
import { ProductTabs } from "@/components/products/ProductTabs";
export default function Page({ searchParams }: { searchParams: SP }) {
  return <SimpleCrudPage cfgKey="brands" path="/products/brands" searchParams={searchParams} tabs={<ProductTabs current="/products/brands" />} />;
}
