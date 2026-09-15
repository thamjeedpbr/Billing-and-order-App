import { SimpleCrudPage, type SP } from "@/components/crud/SimpleCrudPage";

export default function Page({ searchParams }: { searchParams: SP }) {
  return <SimpleCrudPage cfgKey="kitchen-stations" path="/settings/kitchen-stations" searchParams={searchParams} />;
}
