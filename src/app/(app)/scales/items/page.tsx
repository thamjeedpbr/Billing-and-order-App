import { can, requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { scaleItems } from "@/lib/services/scales";
import { LinkButton, PageHeader } from "@/components/ui";
import { ScalesTabs } from "@/components/scales/ScalesTabs";
import { ScaleItemsTable } from "@/components/scales/ScaleItemsTable";

export const dynamic = "force-dynamic";

/** docs/35 — Scale items: which items go on the label scales, their scale codes (PLU), use-by days and prices. */
export default async function ScaleItemsPage({ searchParams }: { searchParams: Promise<{ q?: string; show?: string }> }) {
  const session = await requirePermission("scales.view");
  const sp = await searchParams;
  const { items, missing } = await scaleItems(await getDb(), session.business!.id, { includeMissing: true });
  const q = (sp.q ?? "").trim().toLowerCase();
  const shown = q ? items.filter((i) => i.name.toLowerCase().includes(q) || i.plu === q.replace(/^0+(?=.)/, "") || i.sku.toLowerCase().includes(q) || (i.category ?? "").toLowerCase().includes(q)) : items;
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Scale items" subtitle={`${items.length} item${items.length === 1 ? "" : "s"} on the label scales${missing.length ? ` · ${missing.length} without a code` : ""}`}
        actions={<>{can(session, "scales.send") && <LinkButton href="/scales/export?preset=csv" prefetch={false}>Download CSV</LinkButton>}{can(session, "product.edit_prices") && <LinkButton href="/inventory/prices">Change prices</LinkButton>}</>}
        tabs={<ScalesTabs value="items" canManage={can(session, "scales.manage")} />} />
      <ScaleItemsTable items={shown} missing={missing} q={sp.q ?? ""} onlyMissing={sp.show === "missing"} canEdit={can(session, "scales.items")} sym={session.business!.currencySymbol} />
    </div>
  );
}
