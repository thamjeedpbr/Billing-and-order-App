import "server-only";
import { AppError } from "@/lib/errors";
import { authUrl, Drive, exchangeCode, gdriveClient, pkce } from "@/lib/desktop/gdrive";
import { isOffline } from "@/lib/desktop/pc-backup-rules";
import { saveForRestore } from "@/lib/desktop/restore-file";
import { gdriveRedirect } from "@/lib/services/pc-backup";

/**
 * docs/38 §14 — a new PC, before it has a shop: sign in to Google Drive, see the shops' backups there, fetch one for the
 * desktop shell to restore. There is no business row to keep anything in, so the sign-in lives in this process's memory
 * only (the route and the page's actions may be separate bundles: hence globalThis) and is gone when the app closes or
 * the backup was fetched. It isn't revoked at Google: that would also end the old PC's sign-in, which may still copy.
 */
type SignIn = { state: string; verifier: string; redirectUri: string; exp: number; used?: boolean; error?: string; email?: string; drive?: Drive };
const memory = globalThis as unknown as { __qpRestore?: SignIn };
const MINUTES_15 = 15 * 60_000;

export type RestoreShop = { id: string; name: string; files: Array<{ id: string; name: string; bytes: number; at: string | null; locked: boolean }> };
export type RestoreSignIn = { state: "none" } | { state: "waiting" } | { state: "error"; error: string } | { state: "done"; email: string };

const reason = (e: unknown) => (isOffline(e) ? "No internet — connect and try again." : e instanceof Error ? e.message.slice(0, 300) : "Something went wrong");

export async function startRestoreSignIn(origin: string) {
  const client = gdriveClient();
  if (!client) throw new AppError("Google Drive isn't ready on this PC yet. Use Company › Sync company details, then try again.");
  const redirectUri = gdriveRedirect(origin);
  const p = await pkce();
  memory.__qpRestore = { state: p.state, verifier: p.verifier, redirectUri, exp: Date.now() + MINUTES_15 };
  return authUrl({ clientId: client.id, redirectUri, challenge: p.challenge, state: p.state });
}

/** Google sent the browser back (/api/hub/gdrive) and this PC has no shop yet. */
export async function finishRestoreSignIn(q: { state: string | null; code: string | null; error: string | null }): Promise<{ ok: boolean; message: string }> {
  const p = memory.__qpRestore;
  if (!p || !q.state || q.state !== p.state || p.used) return { ok: false, message: "This sign-in link is old or was already used. Go back to the app and press Sign in with Google again." };
  p.used = true;
  const fail = (message: string) => { p.error = message; return { ok: false, message }; };
  if (Date.now() > p.exp) return fail("The sign-in took too long. Go back to the app and press Sign in with Google again.");
  if (q.error || !q.code) return fail(q.error === "access_denied" ? "Google Drive was not allowed. Go back to the app to try again." : `Google said: ${q.error ?? "no code"}`);
  const client = gdriveClient();
  if (!client) return fail("Google Drive isn't ready on this PC yet.");
  try {
    const t = await exchangeCode(client, { code: q.code, verifier: p.verifier, redirectUri: p.redirectUri });
    const drive = new Drive(client, t.refreshToken, t.accessToken);
    const who = await drive.about();
    p.drive = drive; p.email = who.email;
    return { ok: true, message: `Signed in as ${who.email}. Choose the backup in the app.` };
  } catch (e) { return fail(reason(e)); }
}

export function restoreSignInState(): RestoreSignIn {
  const p = memory.__qpRestore;
  if (!p) return { state: "none" };
  if (p.drive) return { state: "done", email: p.email ?? "" };
  if (p.error) return { state: "error", error: p.error };
  return Date.now() > p.exp ? { state: "error", error: "The sign-in took too long — press Sign in with Google again" } : { state: "waiting" };
}

/** "billing-2026-12-01-20-00.backup.gz" → when it was made (the desktop shell names them in UTC). */
export function madeAt(name: string): string | null {
  const m = /^billing-(\d{4})-(\d\d)-(\d\d)-(\d\d)-(\d\d)/.exec(name);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00.000Z` : null;
}

const signedIn = () => { const d = memory.__qpRestore?.drive; if (!d) throw new AppError("Sign in with Google first"); return d; };

export async function restoreShops(): Promise<RestoreShop[]> {
  const drive = signedIn();
  try {
    return (await drive.backups()).map((f) => ({ ...f, files: f.files.map((x) => ({ ...x, at: madeAt(x.name), locked: x.name.endsWith(".locked") })) }));
  } catch (e) { throw new AppError(reason(e)); }
}

/** Fetch one of the listed backups; the shell restores the returned file. */
export async function fetchRestoreFile(id: string): Promise<string> {
  const drive = signedIn();
  const file = (await restoreShops()).flatMap((f) => f.files).find((f) => f.id === id);
  if (!file) throw new AppError("That backup isn't in Google Drive any more");
  let data: Uint8Array;
  try { data = await drive.download(file.id); } catch (e) { throw new AppError(reason(e)); }
  return saveForRestore(file.name, data);
}
