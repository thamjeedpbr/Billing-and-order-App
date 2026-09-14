import { StockDocList } from "@/components/inventory/StockDocList";
import type { SP } from "@/components/crud/SimpleCrudPage";
export default function Page({ searchParams }: { searchParams: SP }) { return <StockDocList type="stock_adjustment" searchParams={searchParams} />; }
