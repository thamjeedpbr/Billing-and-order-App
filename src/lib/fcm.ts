import "server-only";
import { createHash, createPrivateKey, sign } from "node:crypto";
import type { PushResult } from "@/lib/web-push";
import type { PushMessage } from "@/lib/qr-menu/push";

/**
 * docs/41 §7 — a message to the Android app with the app closed, through Firebase Cloud Messaging (HTTP v1). The platform
 * has one Firebase project, set in Super admin › Integrations: its service account (secret) signs us in, and the app is
 * told which project to listen to (not secret) when somebody switches messages on, so no app build holds either.
 */
export const ANDROID_PACKAGE = "com.quikpair.billing";
export type FirebaseKey = { projectId: string; clientEmail: string; privateKey: string };
export type FirebaseApp = { projectId: string; appId: string; apiKey: string; senderId: string };

const json = (text: string): Record<string, unknown> | null => { try { const v: unknown = JSON.parse(text); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; } };
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The file from Firebase › Project settings › Service accounts › Generate new private key. null = not that file. */
export function serviceAccount(text: string): FirebaseKey | null {
  const j = json(text), k = { projectId: str(j?.project_id), clientEmail: str(j?.client_email), privateKey: str(j?.private_key) };
  if (j?.type !== "service_account" || !/^[a-z0-9-]{4,40}$/.test(k.projectId) || !/^[^\s@]+@[^\s@]+$/.test(k.clientEmail)) return null;
  try { createPrivateKey(k.privateKey); return k; } catch { return null; }
}

/** google-services.json from the project's Android app, or what we kept of it. null = not that file, or not for our app. */
export function firebaseApp(text: string): FirebaseApp | null {
  const j = json(text);
  if (!j) return null;
  type Client = { client_info?: { mobilesdk_app_id?: string; android_client_info?: { package_name?: string } }; api_key?: Array<{ current_key?: string }> };
  const p = j.project_info as { project_id?: string; project_number?: string } | undefined;
  const c = Array.isArray(j.client) ? (j.client as Client[]).find((x) => x?.client_info?.android_client_info?.package_name === ANDROID_PACKAGE) : undefined;
  const a = p ? { projectId: str(p.project_id), senderId: str(p.project_number), appId: str(c?.client_info?.mobilesdk_app_id), apiKey: str(c?.api_key?.[0]?.current_key) }
    : { projectId: str(j.projectId), senderId: str(j.senderId), appId: str(j.appId), apiKey: str(j.apiKey) };
  return a.projectId && /^\d+$/.test(a.senderId) && /^\d+:\d+:android:[0-9a-f]+$/.test(a.appId) && /^[\w-]{20,100}$/.test(a.apiKey) ? a : null;
}

/** How a tablet is kept in `push_subscriptions`: its Firebase token as the address, no browser keys. */
const PREFIX = "fcm:";
export const appAddress = /^fcm:[\w:.-]{20,1000}$/;
export const isApp = (endpoint: string) => endpoint.startsWith(PREFIX);

let access: { of: string; token: string; until: number } | null = null;
/** Google's pass for an hour. Throws when Google refuses the key. */
export async function firebaseAccess(k: FirebaseKey, now = Date.now()): Promise<string> {
  const of = createHash("sha256").update(k.clientEmail + k.privateKey).digest("hex");
  if (access?.of === of && access.until > now) return access.token;
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url"), at = Math.floor(now / 1000), aud = "https://oauth2.googleapis.com/token";
  const body = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iss: k.clientEmail, scope: "https://www.googleapis.com/auth/firebase.messaging", aud, iat: at, exp: at + 3600 })}`;
  const r = await fetch(aud, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${body}.${Buffer.from(sign("sha256", Buffer.from(body), createPrivateKey(k.privateKey))).toString("base64url")}` }),
  });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!r.ok || !j.access_token) throw new Error(`Google refused the Firebase key (${r.status} ${str(j.error).slice(0, 60)})`);
  access = { of, token: j.access_token, until: now + Math.max(60, (j.expires_in ?? 3600) - 300) * 1000 };
  return j.access_token;
}

type Refusal = { error?: { status?: string; message?: string; details?: Array<{ errorCode?: string; fieldViolations?: Array<{ field?: string }> }> } };
async function post(k: FirebaseKey, message: object, only: boolean) {
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${k.projectId}/messages:send`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000), headers: { authorization: `Bearer ${await firebaseAccess(k)}`, "content-type": "application/json" },
    body: JSON.stringify({ message, ...(only ? { validate_only: true } : {}) }),
  });
  const e = r.ok ? undefined : ((await r.json().catch(() => ({}))) as Refusal).error;
  // this tablet's token is no good any more: the app was removed, or it belongs to another project
  const gone = (e?.details ?? []).some((d) => d.errorCode === "UNREGISTERED" || d.errorCode === "SENDER_ID_MISMATCH" || d.fieldViolations?.some((f) => f.field === "message.token"));
  return { ok: r.ok, status: r.status, gone, message: str(e?.message).slice(0, 200) };
}

/** Sends one to a tablet, trying again once after a blip. Data only: the app itself makes the notification (OrderPush.kt). */
export async function sendToApp(k: FirebaseKey, endpoint: string, m: PushMessage, ttl: number, wait = 1500): Promise<PushResult> {
  const message = { token: endpoint.slice(PREFIX.length), data: { title: m.title, body: m.body, url: m.url, tag: m.tag, ...(m.kind ? { kind: m.kind } : {}) }, android: { priority: "HIGH", ttl: `${ttl}s` } };
  for (let again = false; ; again = true) {
    try {
      const r = await post(k, message, false);
      if (r.ok) return "sent";
      if (r.gone) return "gone";
      if (r.status === 401) access = null; // the pass ended early: a new one for the second try
      else if (r.status !== 429 && r.status < 500) { console.error("firebase refused", r.status, r.message); return "failed"; }
    } catch (e) { if (again) console.error("firebase", e instanceof Error ? e.message : e); }
    if (again) return "failed";
    await new Promise((done) => setTimeout(done, wait));
  }
}

/** Would Firebase take our messages? Asks about a made-up tablet, and sends nothing. null = yes, else what is wrong. */
export async function firebaseProblem(k: FirebaseKey): Promise<string | null> {
  try {
    const r = await post(k, { token: "check", data: { check: "1" } }, true);
    return r.ok || r.gone || r.status === 400 ? null : `Firebase said: ${r.message || r.status}`;
  } catch (e) { return e instanceof Error && e.message.startsWith("Google refused") ? `${e.message}. Make a new private key in Firebase and paste it.` : "Google can't be reached right now. Try again in a minute."; }
}
