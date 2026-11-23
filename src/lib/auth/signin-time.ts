/**
 * "Sign out everywhere" (Settings › Users): when a website sign-in happened, and whether it predates `users.signed_out_at`.
 * Pure — lib/auth/session.ts realSignedInAt / getSession use it.
 */

/** The sign-in time (ms) a Supabase access token carries; null when it can't be read. */
export function signedInAt(jwt: string): number | null {
  try {
    const part = jwt.split(".")[1] ?? "";
    const body = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)))) as { amr?: Array<{ timestamp?: number }>; iat?: number };
    const amr = (body.amr ?? []).map((a) => Number(a.timestamp)).filter((t) => Number.isFinite(t) && t > 0);
    const sec = amr.length ? Math.min(...amr) : Number(body.iat);
    return Number.isFinite(sec) && sec > 0 ? sec * 1000 : null;
  } catch { return null; }
}

/** Was this sign-in made before the user was signed out everywhere? (row_to_json gives the time as a string.) */
export const signedOutSince = (signedOut: Date | string | null | undefined, signedIn: number | null) =>
  signedOut != null && signedIn != null && signedIn < new Date(signedOut).getTime();
