import { z } from "zod";
import { ORDER_LIMITS } from "./order";

/**
 * docs/41 §6a — a guest signed in on the menu: a name and a phone number, kept by this browser in a cookie of the shop's
 * own. Nobody checks the number, so it may give prices and say whose order it is, but never open what another phone ordered:
 * past orders need `device`, this browser's own unguessable id, too.
 */
export const DEVICE_ID = /^[A-Za-z0-9-]{16,64}$/;
export const signInSchema = z.object({
  name: z.string().trim().min(1, "Enter your name.").max(ORDER_LIMITS.name).regex(/\p{L}/u, "The name needs at least one letter.").transform((v) => v.replace(/\s+/g, " ")),
  phone: z.string().trim().min(1, "Enter your phone number.").max(30), device: z.string().regex(DEVICE_ID),
});
export type Me = z.infer<typeof signInSchema>;
/** Browsers keep a cookie 400 days at most; every sign-in and order starts them again. */
const KEPT_S = 400 * 24 * 60 * 60;

export const meCookie = (token: string) => `qm_me_${/^\d+/.exec(token)?.[0] ?? "0"}`;
export function readMe(raw: string | undefined): Me | null {
  if (!raw || raw.length > 1500) return null;
  try { const r = signInSchema.safeParse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8"))); return r.success ? r.data : null; } catch { return null; }
}
/** The Set-Cookie line that keeps them signed in, or (null) signs them out. */
export const meHeader = (token: string, me: Me | null, secure = process.env.NODE_ENV === "production") =>
  `${meCookie(token)}=${me ? Buffer.from(JSON.stringify(me)).toString("base64url") : ""}; Path=/m/; Max-Age=${me ? KEPT_S : 0}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
