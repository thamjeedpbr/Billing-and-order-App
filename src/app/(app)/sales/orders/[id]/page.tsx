import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { getSalesOrder } from "@/lib/services/sales-orders";
import { OrderDetailView } from "@/components/sales-orders/OrderDetailView";
import { onlinePaymentsOfOrder } from "@/lib/services/online-pay";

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
  // docs/27 §7d: paid online — what Razorpay took and refunded, for the online order card
  const online = (order.meta as { online?: unknown } | null)?.online
    ? (await onlinePaymentsOfOrder(session.business!.id, orderId)).map((p) => ({
        id: p.id, status: p.status, amount: p.amount, method: p.method, reference: p.rzpPaymentId, at: (p.paidAt ?? p.createdAt).toISOString(), error: p.error, refunds: p.refunds, refundable: p.refundable, test: p.mode === "test",
      }))
    : [];

  return (
    <OrderDetailView
      order={order}
      sym={session.business!.currencySymbol}
      canConfirmCounter={can(session, "kitchen.confirm_from_counter")}
      canInvoice={can(session, "sales_order.create_invoice")}
      canCancel={can(session, "sales_order.cancel")}
      canReprint={can(session, "kitchen.orders.reprint")}
      canBlockNumber={can(session, "ecommerce.block_number")}
      canSaveAddress={can(session, "contact.customer.update")}
      onlinePayments={online}
      canRefund={can(session, "ecommerce.refund")}
    />
  );
}
