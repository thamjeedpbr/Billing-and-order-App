import { SimpleCrudPage, type SP } from "@/components/crud/SimpleCrudPage";
export default function Page({ searchParams }: { searchParams: SP }) {
  return <SimpleCrudPage cfgKey="payment-accounts" path="/payments/accounts" searchParams={searchParams} />;
}
