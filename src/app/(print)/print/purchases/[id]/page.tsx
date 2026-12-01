import { redirect } from "next/navigation";

/** The old purchase print: now `/print/doc/purchase/<id>` (docs/33 P3 — the company's template, purchase order or GRN). */
export default async function PurchasePrint({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/print/doc/purchase/${encodeURIComponent(id)}`);
}
