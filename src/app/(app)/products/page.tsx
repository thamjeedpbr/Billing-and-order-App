import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { listProducts } from "@/lib/services/products";
import { Badge, Button, EmptyState, Input, LinkButton, PageHeader } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";

export default async function ProductsPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("product.view");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : ""; const page = Number(sp.page ?? 1) || 1;
  const list = await listProducts(session, { search: q, page });
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const sym = session.business!.currencySymbol;
  return (
    <div>
      <PageHeader title="Products" subtitle={`${list.total} total`} actions={<>
        <LinkButton href="/products/categories">Categories</LinkButton><LinkButton href="/products/units">Units</LinkButton><LinkButton href="/products/price-groups">Price groups</LinkButton>
        {can(session, "product.create") && <LinkButton href="/products/new" variant="primary">+ New product</LinkButton>}</>} />
      <form className="mb-3 flex gap-2"><Input name="q" defaultValue={q} placeholder="Search name, SKU, HSN…" /><Button type="submit" variant="secondary">Search</Button></form>
      {list.rows.length === 0 ? <EmptyState title={q ? "No matches" : "No products yet"} hint="Add units and categories first, then products." action={!q && can(session, "product.create") ? <LinkButton href="/products/new" variant="primary">Add the first product</LinkButton> : undefined} /> : (
        <div className="overflow-x-auto rounded-xl border border-stone-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500"><tr><th className="px-4 py-3">SKU</th><th className="px-4 py-3">Name</th><th className="px-4 py-3">Category</th><th className="px-4 py-3">Unit</th><th className="px-4 py-3">Tax</th><th className="px-4 py-3 text-right">Sell price</th><th className="px-4 py-3">Flags</th></tr></thead>
            <tbody>
              {list.rows.map((p) => (
                <tr key={p.id} className="border-t border-stone-100 hover:bg-stone-50">
                  <td className="px-4 py-3 font-mono text-xs">{p.sku}</td>
                  <td className="px-4 py-3"><Link href={`/products/${p.id}`} className="font-medium text-green-900 hover:underline">{p.name}</Link>{p.type === "variable" && <span className="ml-2 text-xs text-stone-500">{p.variationCount} variations</span>}</td>
                  <td className="px-4 py-3">{p.category ?? "—"}</td>
                  <td className="px-4 py-3">{p.unit}</td>
                  <td className="px-4 py-3">{p.taxCategory ?? "—"}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{p.sellPrice ? `${sym}${Number(p.sellPrice).toLocaleString("en-IN")}` : "—"}</td>
                  <td className="px-4 py-3 space-x-1">{p.requiresProcessing && <Badge tone="amber">✂ kitchen</Badge>}{p.soldByWeight && <Badge tone="blue">weight</Badge>}{!p.isActive && <Badge tone="red">inactive</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {pages > 1 && <div className="flex items-center justify-between border-t px-4 py-2 text-sm"><span>Page {list.page} of {pages}</span><div className="flex gap-2">{list.page > 1 && <Link className="rounded-lg border px-3 py-1.5" href={`/products?q=${encodeURIComponent(q)}&page=${list.page - 1}`}>Previous</Link>}{list.page < pages && <Link className="rounded-lg border px-3 py-1.5" href={`/products?q=${encodeURIComponent(q)}&page=${list.page + 1}`}>Next</Link>}</div></div>}
        </div>
      )}
    </div>
  );
}
