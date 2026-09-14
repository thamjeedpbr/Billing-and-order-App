import { StockDocView } from "@/components/inventory/StockDocView";
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <StockDocView id={Number(id)} kind="adjustment" />; }
