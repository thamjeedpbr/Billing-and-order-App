import { SimpleCrudPage, type SP } from "@/components/crud/SimpleCrudPage";
export default function Page({ searchParams }: { searchParams: SP }) {
  return <SimpleCrudPage cfgKey="payment-methods" path="/settings/payment-methods" searchParams={searchParams} />;
}
