import { flood, readPost, reply } from "@/lib/qr-menu/http";
import { guestPush } from "@/lib/services/push";

/** docs/41 §8 — Notify me and offers, from the guest's page; or no more of them. */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  return (await flood("push", 300)) ?? reply(await guestPush((await params).token, await readPost(req)));
}
