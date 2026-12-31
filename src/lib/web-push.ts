import "server-only";
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from "node:crypto";

/**
 * docs/41 §8 — a message to a phone's browser through its maker's push service (Web Push): encrypted for that one browser
 * (RFC 8291, aes128gcm) and signed with the platform's key (VAPID, RFC 8292). No library: Node's own crypto does it.
 */
export type PushKeys = { publicKey: string; privateKey: string };
export type PushTarget = { endpoint: string; p256dh: string; auth: string };
/** sent · gone = this browser will never take one again (forget it) · failed = not now */
export type PushResult = "sent" | "gone" | "failed";

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");
const raw = (s: string) => Buffer.from(s, "base64url");

export function newPushKeys(): PushKeys {
  const j = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
  return { publicKey: b64u(Buffer.concat([Buffer.from([4]), raw(j.x!), raw(j.y!)])), privateKey: j.d! };
}

/** The browsers' own push services: we never call any other address a phone gives us (docs/41 §9). */
const SERVICES = [/^fcm\.googleapis\.com$/, /^([a-z0-9-]+\.)+push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^([a-z0-9-]+\.)+notify\.windows\.com$/];
export function pushService(endpoint: string): boolean {
  try { const u = new URL(endpoint); return u.protocol === "https:" && !u.port && !u.username && !u.password && SERVICES.some((r) => r.test(u.hostname)); } catch { return false; }
}
/** A browser's public key is a point on the curve (65 bytes), its secret 16 bytes. */
export function pushKeysOk(t: Pick<PushTarget, "p256dh" | "auth">): boolean {
  if (raw(t.auth).length !== 16) return false;
  try { const e = createECDH("prime256v1"); e.generateKeys(); e.computeSecret(raw(t.p256dh)); return true; } catch { return false; }
}

/** The body for one browser. `fixed` = the RFC's example keys, for the test. */
export function encryptPush(t: Pick<PushTarget, "p256dh" | "auth">, text: string, fixed?: { salt: Buffer; privateKey: Buffer }): Buffer {
  const me = createECDH("prime256v1");
  if (fixed) me.setPrivateKey(fixed.privateKey); else me.generateKeys();
  const mine = me.getPublicKey(), theirs = raw(t.p256dh), salt = fixed?.salt ?? randomBytes(16);
  const hk = (ikm: Buffer, s: Buffer, info: Buffer, n: number) => Buffer.from(hkdfSync("sha256", ikm, s, info, n));
  const ikm = hk(me.computeSecret(theirs), raw(t.auth), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, mine]), 32);
  const c = createCipheriv("aes-128-gcm", hk(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16), hk(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const size = Buffer.alloc(4); size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
}

/** Who sends it, signed for that push service for 12 hours. */
export function pushAuth(keys: PushKeys, endpoint: string, now = Date.now()): string {
  const p = raw(keys.publicKey);
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: b64u(p.subarray(1, 33)), y: b64u(p.subarray(33)), d: keys.privateKey } });
  const part = (o: object) => b64u(Buffer.from(JSON.stringify(o)));
  const body = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: "https://quikpair.com" })}`;
  return `vapid t=${body}.${b64u(sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" }))}, k=${keys.publicKey}`;
}

/** Sends one, trying again once after a blip. `ttl` = seconds the service keeps it for a phone that is off. */
export async function sendPush(keys: PushKeys, t: PushTarget, message: object, ttl: number, wait = 1500, urgency: "high" | "normal" = "high"): Promise<PushResult> {
  if (!pushService(t.endpoint)) return "gone";
  for (let again = false; ; again = true) {
    try {
      const r = await fetch(t.endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000), body: new Uint8Array(encryptPush(t, JSON.stringify(message))),
        headers: { authorization: pushAuth(keys, t.endpoint), "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: String(ttl), urgency },
      });
      if (r.ok) return "sent";
      // 404 / 410 = switched off on the phone; 400 / 401 / 403 = made for other keys than ours
      if ([400, 401, 403, 404, 410].includes(r.status)) { if (r.status < 404) console.error("push refused", r.status, (await r.text().catch(() => "")).slice(0, 200)); return "gone"; }
      if (r.status !== 429 && r.status < 500) { console.error("push refused", r.status); return "failed"; }
    } catch (e) { if (again) console.error("push", e instanceof Error ? e.message : e); }
    if (again) return "failed";
    await new Promise((done) => setTimeout(done, wait));
  }
}
