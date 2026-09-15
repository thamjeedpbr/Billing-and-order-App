import { SimpleCrudPage, type SP } from "@/components/crud/SimpleCrudPage";

export default function Page({ searchParams }: { searchParams: SP }) {
  return <SimpleCrudPage cfgKey="printers" path="/settings/printers" searchParams={searchParams} />;
}
