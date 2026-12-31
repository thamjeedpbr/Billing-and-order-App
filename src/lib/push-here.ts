import "server-only";
import { cookies } from "next/headers";
import { getSession } from "@/lib/auth/session";
import { staffPushOff } from "@/lib/services/push";

/** Which `push_subscriptions` row this browser's new-order messages are, so that signing out here ends them (docs/41 §7). */
const COOKIE = "bo_push";
export async function keepPushHere(id: number) {
  (await cookies()).set(COOKIE, String(id), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 365 });
}
/** Before the sign-in ends. Signing out never fails because of it. */
export async function endPushHere() {
  try {
    const jar = await cookies(), id = Number(jar.get(COOKIE)?.value);
    if (!id) return;
    jar.delete(COOKIE);
    const session = await getSession();
    if (session?.business && Number.isSafeInteger(id)) await staffPushOff(session, { id });
  } catch (e) { console.error("push", e instanceof Error ? e.message : e); }
}
