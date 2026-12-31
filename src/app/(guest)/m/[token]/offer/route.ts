import { flood, readPost, reply } from "@/lib/qr-menu/http";
import { offerSeen } from "@/lib/services/offers";

/** docs/41 §8 — from an offer on the phone (public/m/sw.js): it was opened, or "Stop offers" was tapped. */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  return (await flood("offer", 300)) ?? reply(await offerSeen((await params).token, await readPost(req)));
}
