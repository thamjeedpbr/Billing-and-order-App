import "server-only";
import { AppError } from "@/lib/errors";

/**
 * YouTube Data API v3 over plain fetch (docs/30 §4): OAuth (offline refresh token), a resumable upload session the
 * browser PUTs the file to, and a check that the video landed on the right channel. No SDK (Workers runtime).
 */
// `youtube` and not `youtube.readonly`: Google refuses to delete a video without it. The same two as the Quikpair app,
// so one Google client (and its approval) serves both.
export const YOUTUBE_SCOPES = ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube"];
export type GoogleClient = { clientId: string; clientSecret: string };

export function googleAuthUrl(c: Pick<GoogleClient, "clientId">, redirectUri: string, state: string) {
  const q = new URLSearchParams({ client_id: c.clientId, redirect_uri: redirectUri, response_type: "code", scope: YOUTUBE_SCOPES.join(" "), access_type: "offline", prompt: "consent", include_granted_scopes: "true", state });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

async function tokenCall(body: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  const j = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!res.ok || !j.access_token) throw new AppError(`Google said: ${j.error_description ?? j.error ?? res.status}`);
  return j as { access_token: string; refresh_token?: string; expires_in?: number };
}

export const exchangeCode = (c: GoogleClient, code: string, redirectUri: string) =>
  tokenCall({ code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" });

export async function accessToken(c: GoogleClient, refreshToken: string) {
  return (await tokenCall({ client_id: c.clientId, client_secret: c.clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" })).access_token;
}

/** Give the access back to Google (its rules ask for this when someone disconnects). False = Google didn't confirm. */
export async function revokeToken(token: string): Promise<boolean> {
  try {
    const res = await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }), signal: AbortSignal.timeout(10_000) });
    if (res.ok) return true;
    // already withdrawn in the Google account
    return ((await res.json().catch(() => ({}))) as { error?: string }).error === "invalid_token";
  } catch { return false; }
}

export async function myChannel(token: string): Promise<{ id: string; title: string } | null> {
  const res = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: { authorization: `Bearer ${token}` } });
  const j = (await res.json().catch(() => ({}))) as { items?: Array<{ id: string; snippet?: { title?: string } }> };
  const c = j.items?.[0];
  return c ? { id: c.id, title: c.snippet?.title ?? "" } : null;
}

/**
 * Open a resumable upload session (unlisted, not for kids). The browser PUTs the file to the returned URL; passing the
 * page's Origin lets YouTube answer that PUT with CORS headers.
 */
export async function startResumable(token: string, o: { title: string; description: string; size: number; contentType: string; origin: string }) {
  const res = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=UTF-8", "x-upload-content-length": String(o.size), "x-upload-content-type": o.contentType, origin: o.origin },
    body: JSON.stringify({ snippet: { title: o.title.slice(0, 100), description: o.description.slice(0, 4900), categoryId: "28" }, status: { privacyStatus: "unlisted", selfDeclaredMadeForKids: false, embeddable: true } }),
  });
  const url = res.headers.get("location");
  if (!res.ok || !url) {
    const j = (await res.json().catch(() => ({}))) as { error?: { message?: string; errors?: Array<{ reason?: string }> } };
    const reason = j.error?.errors?.[0]?.reason;
    throw new AppError(reason === "quotaExceeded" || reason === "uploadLimitExceeded" ? "YouTube's daily upload limit is reached — try again tomorrow, or keep the file here" : `YouTube said: ${j.error?.message ?? res.status}`);
  }
  return url;
}

/** The uploaded video as YouTube has it, or null when it isn't on this channel. */
export async function videoOnChannel(token: string, id: string, channelId: string | null) {
  const res = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=snippet,status,contentDetails&id=${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${token}` } });
  const j = (await res.json().catch(() => ({}))) as { items?: Array<{ id: string; snippet?: { channelId?: string }; status?: { uploadStatus?: string }; contentDetails?: { duration?: string } }> };
  const v = j.items?.[0];
  if (!v || (channelId && v.snippet?.channelId !== channelId)) return null;
  return { id: v.id, uploadStatus: v.status?.uploadStatus ?? "uploaded", durationSec: isoSeconds(v.contentDetails?.duration) };
}

export async function deleteYoutube(token: string, id: string) {
  const res = await fetch(`https://www.googleapis.com/youtube/v3/videos?id=${encodeURIComponent(id)}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
  return res.ok || res.status === 404;
}

/** "PT1M5S" → 65 */
export function isoSeconds(d: string | undefined): number | null {
  const m = d?.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : null;
}
