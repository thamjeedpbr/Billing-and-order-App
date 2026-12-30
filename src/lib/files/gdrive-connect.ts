import "server-only";
import { and, eq } from "drizzle-orm";
import { getControlDb, schema as s } from "@/lib/db/client";
import { logPlatform } from "@/lib/db/log";
import { open, seal } from "@/lib/db/secret-box";
import { authUrl, Drive, exchangeCode, pkce } from "@/lib/desktop/gdrive";
import { AppError } from "@/lib/errors";
import { gdriveRedirectUri, gdriveWebClient } from "./gdrive-web";

/**
 * docs/31 §A4 — sign a business's second backup copy in to a Google Drive. Who may ask is checked by the routes
 * (/api/backups/google/start and /callback). The state Google hands back is sealed: business, user, who asked, the
 * PKCE verifier and an expiry, so it can't be read or altered on the way.
 */
export type ConnectState = { bid: number; uid: number; by: "admin" | "own" | "platform"; verifier: string; exp: number };

/** A company connects its own second copy only where Super admin hasn't put one of another kind. */
export async function secondCopyRow(bid: number) {
  const [row] = await (await getControlDb()).select().from(s.backupTargets).where(and(eq(s.backupTargets.businessId, bid), eq(s.backupTargets.slot, "secondary")));
  return row;
}

export async function gdriveSignInUrl(v: { bid: number; uid: number; by: "admin" | "own" | "platform" }, origin: string): Promise<string> {
  const client = await gdriveWebClient();
  if (!client) throw new AppError("Google Drive isn't set up yet (Super admin › Google Drive backups)");
  const { verifier, challenge } = await pkce();
  const state = await seal(JSON.stringify({ ...v, verifier, exp: Date.now() + 15 * 60_000 } satisfies ConnectState));
  const hint = v.by === "platform" ? null : (await secondCopyRow(v.bid))?.accessKeyId;
  return authUrl({ clientId: client.id, redirectUri: gdriveRedirectUri(origin), challenge, state, hint: hint?.includes("@") ? hint : null });
}

export async function readConnectState(state: string): Promise<ConnectState | null> {
  try {
    const st = JSON.parse(await open(state)) as ConnectState;
    return st.exp > Date.now() ? st : null;
  } catch { return null; }
}

/** Google's code → a folder in that Drive, tried with a test file, saved as the second copy. Returns the account. */
export async function connectGdrive(st: ConnectState, code: string, origin: string): Promise<string> {
  const client = await gdriveWebClient();
  if (!client) throw new AppError("Google Drive isn't set up yet");
  const db = await getControlDb();
  const [biz] = await db.select({ name: s.businesses.name }).from(s.businesses).where(eq(s.businesses.id, st.bid));
  if (!biz && st.by !== "platform") throw new AppError("No such business");
  const t = await exchangeCode(client, { code, verifier: st.verifier, redirectUri: gdriveRedirectUri(origin) });
  const drive = new Drive(client, t.refreshToken, t.accessToken);
  const { email } = await drive.about();
  const folder = await drive.ensureFolder(biz ? `${biz.name} #${st.bid}` : "Platform", { exact: true });
  const test = await drive.upload(folder.id, ".quikpair-check.txt", new TextEncoder().encode("Quikpair backup check"));
  await drive.remove(test);
  // the platform's backup can go to several Drives: signing the same one in again renews it
  const same = st.by === "platform" ? (await db.select().from(s.backupTargets).where(and(eq(s.backupTargets.businessId, 0), eq(s.backupTargets.bucket, folder.id))))[0] : undefined;
  const slot = st.by === "platform" ? same?.slot ?? `p-${crypto.randomUUID().slice(0, 8)}` : "secondary";
  const was = st.by === "platform" ? same : await secondCopyRow(st.bid);
  const values = {
    mode: "gdrive", preset: "gdrive", endpoint: null, region: null, bucket: folder.id, prefix: folder.name, accessKeyId: email || "Google account",
    secretSealed: await seal(t.refreshToken), pathStyle: false, passphraseSealed: was?.passphraseSealed ?? null, lastError: null, updatedBy: st.uid, updatedAt: new Date(),
  };
  await db.insert(s.backupTargets).values({ businessId: st.bid, slot, ...values }).onConflictDoUpdate({ target: [s.backupTargets.businessId, s.backupTargets.slot], set: values });
  await logPlatform(db, { businessId: st.bid, userId: st.uid, entity: "backup_targets", entityId: st.bid, action: "gdrive_connected", changes: { account: email, folder: folder.name, by: st.by } });
  return email;
}
