import { cookies } from "next/headers";
import { flood, readPost, reply } from "@/lib/qr-menu/http";
import { meCookie, meHeader, readMe } from "@/lib/qr-menu/me";
import { guestHistory, guestSignIn } from "@/lib/services/qr-guest";

type Ctx = { params: Promise<{ token: string }> };
/** docs/41 §6a — the signed-in guest's past orders from this browser. */
export async function GET(_req: Request, { params }: Ctx) {
  const { token } = await params, slow = await flood("history", 300);
  if (slow) return slow;
  const orders = await guestHistory(token, readMe((await cookies()).get(meCookie(token))?.value));
  return orders ? reply({ ok: true, orders }) : reply({ ok: false, message: "Sign in to see your orders." }, 401);
}
/** Sign in with a name and a phone number, or `{ out: true }`. */
export async function POST(req: Request, { params }: Ctx) {
  const { token } = await params, slow = await flood("signin", 60);
  if (slow) return slow;
  const body = await readPost(req), out = (body as { out?: unknown } | null)?.out === true;
  const r = out ? { ok: true as const, me: null } : await guestSignIn(token, body), res = reply(r.ok ? { ok: true } : r);
  if (r.ok) res.headers.append("set-cookie", meHeader(token, r.me));
  return res;
}
