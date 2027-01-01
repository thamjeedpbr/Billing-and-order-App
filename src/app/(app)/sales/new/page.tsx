import { requirePermission, can } from "@/lib/auth/session";
import { saleFormOptions } from "@/lib/services/sale-options";
import { SaleForm } from "@/components/sales/SaleForm";
import { laneStampFor } from "@/lib/services/lanes-sale";
import type { SPRec } from "@/lib/list-params";
import { num } from "@/lib/list-params";

export default async function NewSalePage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("sale.create");
  const sp = await searchParams;
  const o = await saleFormOptions(session, { contactIds: [num(sp, "contactId")] });
  // Started from a lane stop: open on that shop and carry the round through to the invoice.
  const lane = can(session, "lanes.view") ? await laneStampFor(session, { laneId: num(sp, "laneId"), tripId: num(sp, "tripId"), contactId: num(sp, "contactId") }) : null;
  return <SaleForm initial={null} {...o} lane={lane} prefillContactId={num(sp, "contactId")} scanFirst={typeof sp.imei === "string" ? sp.imei.trim().slice(0, 64) || null : null} startAsOrder={sp.order === "1" && can(session, "sales_order.create")} />;
}
