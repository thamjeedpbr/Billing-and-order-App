import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { listProducts } from "@/lib/services/products";
import { Badge, Button, EmptyState, LinkButton, PageHeader, Pager, SearchBox, Segmented, SortTh, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";

export default async function ProductsPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("product.view");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : ""; const page = Number(sp.page ?? 1) || 1;
  const status = (typeof sp.status === "string" ? sp.status : "active") as "active" | "inactive" | "all";
  const flag = (typeof sp.flag === "string" ? sp.flag : "") as "" | "kitchen" | "weight";
  const sort = typeof sp.sort === "string" ? sp.sort : "-id";
  const list = await listProducts(session, { search: q, page, status, flag: flag || undefined, sort });
  const link = (o: Record<string, string | number | undefined>) => { const u = new URLSearchParams(); Object.entries({ q, status, flag, sort, page: 1, ...o }).forEach(([k, v]) => { if (v && v !== "" && !(k === "page" && v === 1) && !(k === "status" && v === "active") && !(k === "sort" && v === "-id")) u.set(k, String(v)); }); const qs = u.toString(); return qs ? `/products?${qs}` : "/products"; };
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const sym = session.business!.currencySymbol;
  return (
    <div>
      <PageHeader title="Products" subtitle={`${list.total} records`} actions={<>
        <LinkButton href="/products/categories">Categories</LinkButton><LinkButton href="/products/units">Units</LinkButton><LinkButton href="/products/price-groups">Price groups</LinkButton>
        {can(session, "product.create") && <LinkButton href="/products/new" variant="primary" hotkey="F2" data-hotkey="new">New product</LinkButton>}</>} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search name, SKU, HSN…" className="w-80" hidden={{ status: status !== "active" ? status : undefined, flag: flag || undefined }} /><Button type="submit" variant="secondary">Find</Button>{q && <LinkButton href={link({ q: "" })} variant="ghost">Clear</LinkButton>}</form>
        <span className="ml-auto" />
        <Segmented value={flag} href={(v) => link({ flag: v })} options={[{ value: "", label: "All items" }, { value: "kitchen", label: "✂ Kitchen", tone: "amber" }, { value: "weight", label: "⚖ Weighed", tone: "blue" }]} />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "active", label: "Active", tone: "green" }, { value: "inactive", label: "Inactive", tone: "red" }, { value: "all", label: "All" }]} />
      </Toolbar>
      {list.rows.length === 0 ? <EmptyState title={q ? "No matches" : "No products yet"} hint="Add units and categories first, then products." action={!q && can(session, "product.create") ? <LinkButton href="/products/new" variant="primary">Add the first product</LinkButton> : undefined} /> : (
        <div className="overflow-auto rounded-md border border-line bg-white">
          <table className="dt">
            <thead><tr><th className="w-10 num">#</th><SortTh col="sku" label="SKU" sort={sort} href={(v) => link({ sort: v })} /><SortTh col="name" label="Name" sort={sort} href={(v) => link({ sort: v })} /><SortTh col="category" label="Category" sort={sort} href={(v) => link({ sort: v })} /><th>Unit</th><th>Tax</th><th className="num">Sell price</th><th>Flags</th></tr></thead>
            <tbody>
              {list.rows.map((p, i) => (
                <tr key={p.id} data-href={`/products/${p.id}`}>
                  <td className="num text-ink-soft">{(list.page - 1) * list.pageSize + i + 1}</td>
                  <td className="font-mono text-[12px]">{p.sku}</td>
                  <td><Link href={`/products/${p.id}`} className="font-medium text-brand hover:underline">{p.name}</Link>{p.type === "variable" && <span className="ml-2 text-[11px] text-ink-soft">{p.variationCount} variations</span>}</td>
                  <td>{p.category ?? "—"}</td>
                  <td>{p.unit}</td>
                  <td>{p.taxCategory ?? "—"}</td>
                  <td className="num">{p.sellPrice ? `${sym}${Number(p.sellPrice).toLocaleString("en-IN")}` : "—"}</td>
                  <td className="space-x-1">{p.requiresProcessing && <Badge tone="amber">✂ kitchen</Badge>}{p.soldByWeight && <Badge tone="blue">weight</Badge>}{!p.isActive && <Badge tone="red">inactive</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager page={list.page} pages={pages} href={(p) => link({ page: p })} />
        </div>
      )}
    </div>
  );
}
