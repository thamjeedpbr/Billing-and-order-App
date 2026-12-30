import { ForbiddenError, UnauthenticatedError, requirePermission } from "@/lib/auth/session";
import { withRequestCache } from "@/lib/request-cache";

/**
 * The screens' background refreshes (POS pending orders, kitchen tickets not printed, the WhatsApp unread count, new orders) as
 * plain GET requests. As server actions they queued with the page's other actions — Next runs one at a time — so a
 * refresh in flight could hold up a Bill. Same permission checks as the actions they replace.
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ what: string }> }) {
  const { what } = await ctx.params;
  const locationId = Number(new URL(req.url).searchParams.get("locationId"));
  try {
    const data = await withRequestCache(async () => {
      if (what === "orders") {
        const { getPendingOrdersAction } = await import("@/lib/services/sales-orders");
        return Number.isInteger(locationId) && locationId > 0 ? getPendingOrdersAction(locationId) : [];
      }
      if (what === "kitchen-print") {
        const session = await requirePermission("kitchen.orders.view");
        if (!Number.isInteger(locationId) || locationId <= 0) return [];
        const [{ printProblems }, { getDb }] = await Promise.all([import("@/lib/services/print"), import("@/lib/db/client")]);
        return printProblems(await getDb() as never, session.business!.id, locationId);
      }
      if (what === "whatsapp") {
        const session = await requirePermission("whatsapp.inbox.view");
        const { unreadChats } = await import("@/lib/services/whatsapp-inbox");
        return { count: await unreadChats(session) };
      }
      if (what === "new-orders") {
        const session = await requirePermission("sales_order.view_all");
        const { orderPoll } = await import("@/lib/services/order-flow");
        return orderPoll(session);
      }
      return null;
    });
    if (data === null) return Response.json({ error: "Not found" }, { status: 404 });
    return Response.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof UnauthenticatedError) return Response.json({ error: "Please sign in." }, { status: 401 });
    if (e instanceof ForbiddenError) return Response.json({ error: "Forbidden" }, { status: 403 });
    console.error(e);
    return Response.json({ error: "Something went wrong" }, { status: 500 });
  }
}
