import { flood, readPost, reply } from "@/lib/qr-menu/http";
import { placeTableOrder } from "@/lib/services/qr-order";

/** docs/41 §6 — Place order, from the guest's page. */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  return (await flood("place", 120)) ?? reply(await placeTableOrder((await params).token, await readPost(req), req.headers.get("user-agent")?.slice(0, 400)));
}
