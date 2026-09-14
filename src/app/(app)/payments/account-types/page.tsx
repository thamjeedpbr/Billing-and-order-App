import { SimpleCrudPage, type SP } from "@/components/crud/SimpleCrudPage";
export default function Page({ searchParams }: { searchParams: SP }) {
  return <SimpleCrudPage cfgKey="account-types" path="/payments/account-types" searchParams={searchParams} />;
}
