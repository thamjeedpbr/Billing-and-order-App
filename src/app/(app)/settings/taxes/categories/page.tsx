import { SimpleCrudPage, type SP } from "@/components/crud/SimpleCrudPage";
export default function Page({ searchParams }: { searchParams: SP }) {
  return <SimpleCrudPage cfgKey="tax-categories" path="/settings/taxes/categories" searchParams={searchParams} />;
}
