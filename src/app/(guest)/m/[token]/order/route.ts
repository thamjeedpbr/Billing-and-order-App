import { flood, readPost, reply } from "@/lib/qr-menu/http";
import { meHeader } from "@/lib/qr-menu/me";
import { placeTableOrder } from "@/lib/services/qr-order";

/** docs/41 §6 — Place order, from the guest's page. A name and a phone number given with it sign the guest in (§6a). */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const slow = await flood("place", 120);
  if (slow) return slow;
  const { token } = await params, r = await placeTableOrder(token, await readPost(req), req.headers.get("user-agent")?.slice(0, 400));
  if (!r.ok || !r.me) return reply(r);
  const { me, ...rest } = r, res = reply({ ...rest, signedIn: true });
  res.headers.append("set-cookie", meHeader(token, me));
  return res;
}
