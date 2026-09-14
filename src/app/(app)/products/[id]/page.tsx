import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { getProduct, productFormOptions } from "@/lib/services/products";
import { Badge, Card, LinkButton, RecordHeader } from "@/components/ui";

export default async function ProductDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("product.view");
  const p = await getProduct(session, Number(id));
  if (!p) notFound();
  const opts = await productFormOptions(session.business!.id);
  const sym = session.business!.currencySymbol;
  const m = (v: string | number | null | undefined) => (v == null || v === "" ? "—" : `${sym}${Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`);
  const showCost = can(session, "product.view_purchase_price");
  return (
    <div>
      <RecordHeader backHref="/products" title={p.name} code={p.sku ?? undefined} meta={<>{opts.units.find((u) => u.id === p.unitId)?.shortName ?? ""}{p.type === "variable" ? " · variable" : ""}</>}
        pills={<>{p.requiresProcessing && <Badge tone="amber">✂ {p.processingType}</Badge>}{p.soldByWeight && <Badge tone="blue">weight</Badge>}{p.isActive ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge>}</>}
        actions={<>{can(session, "product.update") && <LinkButton href={`/products/${p.id}/edit`} variant="primary" hotkey="F2" data-hotkey="new">Edit</LinkButton>}<LinkButton variant="ghost" href="#" aria-disabled title="Phase 2">Stock history</LinkButton><LinkButton variant="ghost" href="#" aria-disabled title="Phase 2">Print label</LinkButton></>} />
      <div className="grid gap-3 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <h2 className="mb-3 font-bold">Variations & prices</h2>
          <table className="dt">
            <thead><tr><th className="py-1">Variation</th><th className="py-1">SKU</th>{showCost && <th className="py-1 text-right">Cost (exc)</th>}<th className="py-1 text-right">Sell (inc)</th>{opts.priceGroups.map((g) => <th key={g.id} className="py-1 text-right">{g.name}</th>)}</tr></thead>
            <tbody>{p.variations.map((v) => <tr key={v.id} className="border-t border-line-soft"><td className="py-2">{v.name === "DEFAULT" ? "—" : v.name}</td><td className="font-mono text-xs">{v.sku}</td>{showCost && <td className="text-right tabular-nums">{m(v.purchasePriceExc)}</td>}<td className="text-right tabular-nums font-semibold">{m(v.sellPriceInc)}</td>{opts.priceGroups.map((g) => <td key={g.id} className="text-right tabular-nums">{m(v.groupPrices[String(g.id)])}</td>)}</tr>)}</tbody>
          </table>
          <p className="mt-3 text-[11.5px] text-ink-soft">Stock by location, batches and history appear once Inventory (Phase 2) is built.</p>
        </Card>
        <Card>
          <h2 className="mb-3 font-bold">Details</h2>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <dt className="text-ink-soft">Category</dt><dd>{opts.categories.find((c) => c.id === p.categoryId)?.name ?? "—"}</dd>
            <dt className="text-ink-soft">Brand</dt><dd>{opts.brands.find((c) => c.id === p.brandId)?.name ?? "—"}</dd>
            <dt className="text-ink-soft">Tax</dt><dd>{opts.taxCats.find((c) => c.id === p.taxCategoryId)?.name ?? "No tax"} · {p.taxMode}</dd>
            <dt className="text-ink-soft">HSN</dt><dd>{p.hsnCode ?? "—"}</dd>
            <dt className="text-ink-soft">Stock</dt><dd>{p.manageStock ? `tracked${p.alertQuantity ? `, alert at ${p.alertQuantity}` : ""}` : "not tracked"}</dd>
            <dt className="text-ink-soft">Batches / expiry</dt><dd>{[p.trackBatches && "batches", p.trackExpiry && "expiry"].filter(Boolean).join(", ") || "—"}</dd>
            <dt className="text-ink-soft">Flags</dt><dd className="space-x-1">{p.requiresProcessing && <Badge tone="amber">✂ {p.processingType}</Badge>}{p.soldByWeight && <Badge tone="blue">weight</Badge>}{p.notForSelling && <Badge>raw material</Badge>}{!p.isActive && <Badge tone="red">inactive</Badge>}</dd>
          </dl>
        </Card>
      </div>
    </div>
  );
}
