import { SimpleCrudPage, type SP } from "@/components/crud/SimpleCrudPage";
import { ProductTabs } from "@/components/products/ProductTabs";
export default function Page({ searchParams }: { searchParams: SP }) {
  return <SimpleCrudPage cfgKey="attribute-sets" path="/products/attributes" searchParams={searchParams} tabs={<ProductTabs current="/products/attributes" />} />;
}
