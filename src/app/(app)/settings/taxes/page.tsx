import Link from "next/link";
import { and, eq, isNull } from "drizzle-orm";
import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { Badge, Card, LinkButton, PageHeader } from "@/components/ui";
import { TaxRuleForm } from "./TaxRuleForm";
import type { SP } from "@/components/crud/SimpleCrudPage";

export default async function TaxesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("settings.taxes");
  const sp = await searchParams;
  const db = await getDb();
  const bid = session.business!.id;
  const cats = await db.select().from(s.taxCategories).where(and(eq(s.taxCategories.businessId, bid), isNull(s.taxCategories.deletedAt))).orderBy(s.taxCategories.nominalRate);
  const rules = await db.select().from(s.taxRules).where(eq(s.taxRules.businessId, bid)).orderBy(s.taxRules.taxCategoryId, s.taxRules.priority);
  const editId = typeof sp.edit === "string" ? Number(sp.edit) : null;
  const newFor = typeof sp.new === "string" ? Number(sp.new) : null;
  const editing = editId ? rules.find((r) => r.id === editId) ?? null : null;
  const showForm = Boolean(editing || newFor !== null);
  const label = (t: string | null, map: Record<string, string>) => (t ? map[t] ?? t : "Any");

  return (
    <div className={showForm ? "grid gap-6 lg:grid-cols-[1fr_400px]" : ""}>
      <div>
        <PageHeader title="Tax categories & rules" subtitle="A product carries a category; rules decide which components apply at billing time."
          actions={<><LinkButton href="/settings/taxes/categories?new=1" variant="primary">+ New category</LinkButton><LinkButton href="/settings/taxes/components">Components</LinkButton></>} />
        <div className="flex flex-col gap-4">
          {cats.map((c) => (
            <Card key={c.id}>
              <div className="mb-2 flex items-center justify-between">
                <div><span className="text-lg font-bold">{c.name}</span> <span className="ml-2 text-sm text-stone-500">nominal {c.nominalRate}%</span> {!c.isActive && <Badge tone="amber">inactive</Badge>}</div>
                <div className="flex gap-2"><Link href={`/settings/taxes/categories?edit=${c.id}`} className="text-sm font-semibold text-green-800">Edit</Link><Link href={`/settings/taxes?new=${c.id}`} className="text-sm font-semibold text-green-800">+ Rule</Link></div>
              </div>
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase text-stone-500"><tr><th className="py-1">Rule</th><th>Supply</th><th>Customer</th><th>Components</th><th>Effective</th><th className="text-right">Priority</th><th /></tr></thead>
                <tbody>
                  {rules.filter((r) => r.taxCategoryId === c.id).map((r) => (
                    <tr key={r.id} className={`border-t border-stone-100 ${!r.isActive ? "opacity-50" : ""}`}>
                      <td className="py-2">{r.name ?? "—"}</td>
                      <td>{label(r.supplyType, { intra_state: "Intra-state", inter_state: "Inter-state", export: "Export", sez: "SEZ" })}</td>
                      <td>{label(r.customerType, { registered: "Registered", unregistered: "Unregistered" })}</td>
                      <td className="tabular-nums">{r.components.length ? r.components.map((x) => `${x.component} ${x.rate}%`).join(" + ") : "0 %"}</td>
                      <td className="tabular-nums">{String(r.effectiveFrom) === "1900-01-01" ? "always" : String(r.effectiveFrom)}{r.effectiveTo ? ` → ${r.effectiveTo}` : ""}</td>
                      <td className="text-right tabular-nums">{r.priority}</td>
                      <td className="text-right"><Link href={`/settings/taxes?edit=${r.id}`} className="text-sm font-semibold text-green-800">Edit</Link></td>
                    </tr>
                  ))}
                  {rules.filter((r) => r.taxCategoryId === c.id).length === 0 && <tr><td colSpan={7} className="py-2 text-red-700">No rules — products in this category cannot be billed until a rule exists.</td></tr>}
                </tbody>
              </table>
            </Card>
          ))}
        </div>
      </div>
      {showForm && <Card><TaxRuleForm categories={cats.map((c) => ({ id: c.id, name: c.name }))} initial={editing ? { ...editing, effectiveFrom: String(editing.effectiveFrom), effectiveTo: editing.effectiveTo ? String(editing.effectiveTo) : null } : null} categoryId={newFor} /></Card>}
    </div>
  );
}
