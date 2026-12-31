import { flood, readPost, reply } from "@/lib/qr-menu/http";
import { guestOrder, guestStep } from "@/lib/services/qr-order";

type Ctx = { params: Promise<{ token: string; id: string }> };
/** docs/41 §6 — the guest's order as it is now; only its own unguessable id opens it. */
export async function GET(_req: Request, { params }: Ctx) {
  const { token, id } = await params;
  const slow = await flood("order", 1500);
  if (slow) return slow;
  const order = await guestOrder(token, id);
  return order ? reply({ ok: true, order }) : reply({ ok: false, message: "No such order." }, 404);
}
/** Cancel until the shop accepts, pay online, or pay the staff instead: `{ do: … }` (orderStepSchema). */
export async function POST(req: Request, { params }: Ctx) {
  const { token, id } = await params;
  const slow = await flood("step", 300);
  if (slow) return slow;
  return reply(await guestStep(token, id, await readPost(req)));
}
