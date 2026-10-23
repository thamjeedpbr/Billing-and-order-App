import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { getSalesOrder } from "@/lib/services/sales-orders";
import { OrderDetailView } from "@/components/sales-orders/OrderDetailView";

export default async function SalesOrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await requirePermission("sales_order.view_all");
  const { id } = await params;
  const orderId = Number(id);
  if (!orderId || isNaN(orderId)) notFound();

  const order = await getSalesOrder(session, orderId);
  if (!order) notFound();

  return (
    <OrderDetailView
      order={order}
      sym={session.business!.currencySymbol}
      canConfirmCounter={can(session, "kitchen.confirm_from_counter")}
      canInvoice={can(session, "sales_order.create_invoice")}
      canCancel={can(session, "sales_order.cancel")}
      canReprint={can(session, "kitchen.orders.reprint")}
    />
  );
}
