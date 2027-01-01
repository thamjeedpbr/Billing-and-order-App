import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * docs/38 §5c — Google Drive for a shop PC's backups. OAuth for installed apps: the system browser signs in at Google,
 * which sends it back to this PC's own app server (`http://127.0.0.1:<port>/api/hub/gdrive`, PKCE S256). Scope
 * `drive.file` only: the app sees just the files and folders it made, nothing else in the shop's Drive. Uploads are
 * resumable: a chunk that fails is asked about and continued from where Google has it.
 *
 * The OAuth client is an installed-app client set in Super admin › Google Drive backups. A PC gets it with its company
 * check and keeps it in its data folder (gdrive-client.json, desktop/src/licence.ts), read on every use so it works
 * without a restart. Else the one shipped in the build (app.json `googleDrive`, or DESKTOP_GDRIVE_CLIENT_ID / _SECRET
 * while developing), handed to the app server as GDRIVE_CLIENT_ID / _SECRET.
 * Its "secret" is not a secret by design (Google: installed apps can't keep one).
 */

export const GDRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const REVOKE = "https://oauth2.googleapis.com/revoke";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER = "application/vnd.google-apps.folder";
export const ROOT_FOLDER = "Quikpair backups";

const TIMEOUT = 30_000;
/** Upload in 8 MB pieces (a multiple of 256 KB, as Google asks); a slow line only re-sends the piece that broke. */
export const CHUNK = 8 * 1024 * 1024;
const PIECE_TRIES = 4;

export function gdriveClient(): { id: string; secret: string } | null {
  const dir = process.env.DESKTOP_DATA_DIR;
  if (dir) {
    try {
      const c = JSON.parse(readFileSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ dir, "gdrive-client.json"), "utf8")) as { id?: unknown; secret?: unknown };
      if (typeof c.id === "string" && c.id && typeof c.secret === "string") return { id: c.id, secret: c.secret };
    } catch { /* none from Quikpair yet */ }
  }
  const id = process.env.GDRIVE_CLIENT_ID?.trim();
  return id ? { id, secret: process.env.GDRIVE_CLIENT_SECRET?.trim() ?? "" } : null;
}

/** An error Google gave: `kind` says what the shop can do about it. */
export class DriveError extends Error {
  constructor(message: string, readonly kind: "revoked" | "full" | "busy" | "denied" | "missing" | "other", readonly status = 0) {
    super(message);
    this.name = "DriveError";
    // "busy" (Google's 5xx / too many requests) waits like no internet does (services/pc-backup.ts)
    if (kind === "busy") Object.assign(this, { code: "EPLACE_BUSY" });
  }
}

const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** PKCE: a random verifier and its S256 challenge; plus a random state for the round trip. */
export async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  return { verifier, challenge, state: b64url(crypto.getRandomValues(new Uint8Array(24))) };
}

export function authUrl(v: { clientId: string; redirectUri: string; challenge: string; state: string; hint?: string | null }) {
  const u = new URL(AUTH);
  u.search = new URLSearchParams({
    client_id: v.clientId, redirect_uri: v.redirectUri, response_type: "code", scope: GDRIVE_SCOPE,
    code_challenge: v.challenge, code_challenge_method: "S256", state: v.state,
    access_type: "offline", prompt: "consent", // always a refresh token, also when signing in again
    ...(v.hint ? { login_hint: v.hint } : {}),
  }).toString();
  return u.toString();
}

async function tokenCall(body: Record<string, string>) {
  const r = await fetch(TOKEN, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString(), signal: AbortSignal.timeout(TIMEOUT) });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; error?: string; error_description?: string; scope?: string };
  if (r.ok && j.access_token) return j;
  // unauthorized_client: the sign-in was made with an earlier Google client of ours
  if (j.error === "invalid_grant" || j.error === "unauthorized_client") throw new DriveError("Google access was removed or has expired — sign in to Google Drive again", "revoked", r.status);
  if (r.status >= 500 || r.status === 429) throw new DriveError("Google is busy — it tries again shortly", "busy", r.status);
  throw new DriveError(`Google refused the sign-in: ${j.error_description ?? j.error ?? r.status}`, "denied", r.status);
}

/**
 * Is this client known to Google, with this secret? Asked with a made-up code: Google checks the client first
 * (invalid_client), and only then the code (invalid_grant = the client is right).
 */
export async function knowsClient(c: { id: string; secret: string }, web?: { redirectUri: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const body = new URLSearchParams({ client_id: c.id, client_secret: c.secret, code: "quikpair-check", code_verifier: "q".repeat(43), redirect_uri: web?.redirectUri ?? "http://127.0.0.1:3017/api/hub/gdrive", grant_type: "authorization_code" });
  const r = await fetch(TOKEN, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: body.toString(), signal: AbortSignal.timeout(TIMEOUT) });
  const j = (await r.json().catch(() => ({}))) as { error?: string; error_description?: string };
  if (j.error === "invalid_grant") return { ok: true };
  if (j.error === "invalid_client") return { ok: false, error: "Google doesn't know this client ID and secret together — copy both again from Google Cloud › Clients." };
  if (j.error === "redirect_uri_mismatch") return { ok: false, error: web ? `Google doesn't have this redirect address on the client. Add ${web.redirectUri} under Authorized redirect URIs (the type must be Web application).` : "This client is of the wrong type. Make a new one with the type Desktop app." };
  return { ok: false, error: `Google said: ${j.error_description ?? j.error ?? r.status}` };
}

/** The code Google sent back → a refresh token (kept, sealed) and an access token (an hour). */
export async function exchangeCode(c: { id: string; secret: string }, v: { code: string; verifier: string; redirectUri: string }) {
  const j = await tokenCall({ client_id: c.id, ...(c.secret ? { client_secret: c.secret } : {}), code: v.code, code_verifier: v.verifier, redirect_uri: v.redirectUri, grant_type: "authorization_code" });
  if (!j.refresh_token) throw new DriveError("Google didn't give lasting access — sign in again", "denied");
  if (j.scope && !j.scope.split(" ").includes(GDRIVE_SCOPE)) throw new DriveError("Tick \"See, edit, create and delete only the specific Google Drive files you use with this app\" on Google's page", "denied");
  return { refreshToken: j.refresh_token, accessToken: j.access_token! };
}

export async function accessToken(c: { id: string; secret: string }, refreshToken: string) {
  return (await tokenCall({ client_id: c.id, ...(c.secret ? { client_secret: c.secret } : {}), refresh_token: refreshToken, grant_type: "refresh_token" })).access_token!;
}

/** Forget this PC's access at Google (Disconnect). Never throws: the place goes either way. */
export async function revoke(token: string) {
  try { await fetch(`${REVOKE}?token=${encodeURIComponent(token)}`, { method: "POST", signal: AbortSignal.timeout(TIMEOUT) }); } catch { /* offline: Google drops unused tokens itself */ }
}

/** What Google said, as a DriveError the shop understands. */
async function failure(r: Response, what: string): Promise<DriveError> {
  const j = (await r.json().catch(() => ({}))) as { error?: { message?: string; errors?: Array<{ reason?: string }> } };
  const reason = j.error?.errors?.[0]?.reason ?? "";
  if (r.status === 401) return new DriveError("Google access was removed — sign in to Google Drive again", "revoked", 401);
  if (/storageQuotaExceeded|quotaExceeded/.test(reason)) return new DriveError("Google Drive is full — free some space there or choose another place", "full", r.status);
  if (r.status === 429 || r.status >= 500 || /rateLimitExceeded|userRateLimitExceeded|backendError/.test(reason)) return new DriveError("Google is busy — it tries again shortly", "busy", r.status);
  if (r.status === 404) return new DriveError(`${what}: not found in Google Drive`, "missing", 404);
  return new DriveError(`${what}: ${j.error?.message ?? `Google said ${r.status}`}`, r.status === 403 ? "denied" : "other", r.status);
}

/** A signed-in Drive (one access token; asked again when it runs out). */
export class Drive {
  private token: string | null;
  constructor(private client: { id: string; secret: string }, private refreshToken: string, token?: string) { this.token = token ?? null; }

  private async call(url: string, init: RequestInit & { timeout?: number } = {}, what = "Google Drive"): Promise<Response> {
    for (let i = 0; i < 2; i++) {
      this.token ??= await accessToken(this.client, this.refreshToken);
      const r = await fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(init.timeout ?? TIMEOUT) });
      if (r.status === 401 && i === 0) { this.token = null; continue; } // the hour ran out
      if (!r.ok && r.status !== 308) throw await failure(r, what);
      return r;
    }
    throw new DriveError("Google access was removed — sign in to Google Drive again", "revoked", 401);
  }

  /** The account and its space. */
  async about() {
    const r = await this.call(`${API}/about?fields=user(emailAddress),storageQuota(limit,usage)`);
    const j = (await r.json()) as { user?: { emailAddress?: string }; storageQuota?: { limit?: string; usage?: string } };
    return { email: j.user?.emailAddress ?? "", used: Number(j.storageQuota?.usage ?? 0), limit: j.storageQuota?.limit ? Number(j.storageQuota.limit) : null };
  }

  private async findFolder(name: string, parent: string | null, tag: string, exact = false) {
    const q = [`mimeType='${FOLDER}'`, "trashed=false", `appProperties has { key='qp' and value='${tag}' }`, parent ? `'${parent}' in parents` : null].filter(Boolean).join(" and ");
    const r = await this.call(`${API}/files?${new URLSearchParams({ q, fields: "files(id,name)", spaces: "drive", pageSize: "10" })}`);
    const files = ((await r.json()) as { files?: Array<{ id: string; name: string }> }).files ?? [];
    return files.find((f) => f.name === name) ?? (exact ? null : files[0] ?? null);
  }
  private async makeFolder(name: string, parent: string | null, tag: string) {
    const r = await this.call(`${API}/files?fields=id,name`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, mimeType: FOLDER, appProperties: { qp: tag }, ...(parent ? { parents: [parent] } : {}) }) });
    return (await r.json()) as { id: string; name: string };
  }

  /**
   * "Quikpair backups / <business>" — made once; found again after signing in again (it is the app's own folder).
   * `exact`: only a folder of this very name (the website, where one Google account may hold several companies).
   */
  async ensureFolder(business: string, o: { exact?: boolean } = {}) {
    const name = business.replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 100) || "Shop";
    const root = (await this.findFolder(ROOT_FOLDER, null, "root")) ?? (await this.makeFolder(ROOT_FOLDER, null, "root"));
    const biz = (await this.findFolder(name, root.id, "business", o.exact)) ?? (await this.makeFolder(name, root.id, "business"));
    return { id: biz.id, name: `${ROOT_FOLDER} / ${biz.name}` };
  }

  /** Is the folder still there (not deleted or in the bin)? */
  async folderThere(id: string) {
    try {
      const r = await this.call(`${API}/files/${encodeURIComponent(id)}?fields=id,trashed`);
      return !((await r.json()) as { trashed?: boolean }).trashed;
    } catch (e) { if (e instanceof DriveError && e.kind === "missing") return false; throw e; }
  }

  /** The app's files with this name in the folder. */
  async idsOf(folderId: string, name: string) {
    const q = `name='${name.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}' and '${folderId}' in parents and trashed=false`;
    const r = await this.call(`${API}/files?${new URLSearchParams({ q, fields: "files(id)", spaces: "drive", pageSize: "20" })}`);
    return (((await r.json()) as { files?: Array<{ id: string }> }).files ?? []).map((f) => f.id);
  }

  /** Every shop's backups in this Drive that the app saved (restoring on a new PC, docs/38 §14), newest first. */
  async backups() {
    const list = async (q: string, fields: string) => {
      const out: Array<{ id: string; name: string; size?: string; parents?: string[] }> = [];
      let pageToken: string | undefined;
      do {
        const r = await this.call(`${API}/files?${new URLSearchParams({ q, fields: `nextPageToken,files(${fields})`, spaces: "drive", pageSize: "200", ...(pageToken ? { pageToken } : {}) })}`);
        const j = (await r.json()) as { nextPageToken?: string; files?: typeof out };
        out.push(...(j.files ?? [])); pageToken = j.nextPageToken;
      } while (pageToken && out.length < 5000);
      return out;
    };
    const shops = await list(`mimeType='${FOLDER}' and trashed=false and appProperties has { key='qp' and value='business' }`, "id,name");
    const files = await list("trashed=false and appProperties has { key='qp' and value='backup' }", "id,name,size,parents");
    return shops.map((f) => ({
      id: f.id, name: f.name,
      files: files.filter((x) => x.parents?.includes(f.id) && /^billing-.*\.backup\.gz/.test(x.name)).sort((a, b) => b.name.localeCompare(a.name)).map((x) => ({ id: x.id, name: x.name, bytes: Number(x.size ?? 0) })),
    })).filter((f) => f.files.length);
  }

  async download(id: string) {
    const r = await this.call(`${API}/files/${encodeURIComponent(id)}?alt=media`, { timeout: 10 * 60_000 }, "Reading the file");
    return new Uint8Array(await r.arrayBuffer());
  }

  async remove(id: string) {
    try { await this.call(`${API}/files/${encodeURIComponent(id)}`, { method: "DELETE" }, "Deleting a copy"); } catch (e) { if (!(e instanceof DriveError && e.kind === "missing")) throw e; }
  }

  /**
   * Save a file into the folder (a file of the same name is replaced). Resumable: the session is opened, then the file
   * goes in pieces; a piece that breaks (a dropped line) is asked about and continued from the byte Google has.
   */
  async upload(folderId: string, name: string, data: Uint8Array): Promise<string> {
    const old = await this.idsOf(folderId, name);
    const start = await this.call(`${UPLOAD}?uploadType=resumable&fields=id`, {
      method: "POST", headers: { "content-type": "application/json; charset=UTF-8", "x-upload-content-type": "application/octet-stream", "x-upload-content-length": String(data.length) },
      body: JSON.stringify({ name, parents: [folderId], appProperties: { qp: "backup" } }),
    }, "Starting the upload");
    const session = start.headers.get("location");
    if (!session) throw new DriveError("Google didn't start the upload", "busy");
    let sent = 0, tries = 0;
    for (;;) {
      const end = Math.min(sent + CHUNK, data.length);
      let r: Response;
      try {
        r = await fetch(session, {
          method: "PUT", headers: { "content-range": data.length ? `bytes ${sent}-${end - 1}/${data.length}` : "bytes */0" }, body: data.slice(sent, end) as BodyInit,
          signal: AbortSignal.timeout(TIMEOUT + Math.ceil((end - sent) / 25)),
        });
      } catch (e) {
        if (++tries >= PIECE_TRIES) throw e; // the line is down: the copy waits (services/pc-backup.ts)
        await new Promise((res) => setTimeout(res, 1000 * tries));
        sent = await this.received(session, data.length, sent);
        continue;
      }
      if (r.status === 308) { // Google has bytes 0..N
        sent = rangeEnd(r.headers.get("range"));
        tries = 0;
        continue;
      }
      if (r.ok) {
        const id = ((await r.json().catch(() => ({}))) as { id?: string }).id ?? "";
        for (const o of old) if (o !== id) await this.remove(o).catch(() => {});
        return id;
      }
      if ((r.status >= 500 || r.status === 429) && ++tries < PIECE_TRIES) {
        await new Promise((res) => setTimeout(res, 1000 * tries));
        sent = await this.received(session, data.length, sent);
        continue;
      }
      throw await failure(r, "Uploading");
    }
  }

  /** Ask an upload session how much Google already has. */
  private async received(session: string, total: number, fallback: number) {
    try {
      const r = await fetch(session, { method: "PUT", headers: { "content-range": `bytes */${total}` }, signal: AbortSignal.timeout(TIMEOUT) });
      if (r.status === 308) return rangeEnd(r.headers.get("range"));
    } catch { /* still down: the next PUT tells */ }
    return fallback;
  }
}

/** "bytes=0-1048575" → 1048576 (what Google has); no header = nothing yet. */
export function rangeEnd(h: string | null) {
  const m = /bytes=0-(\d+)/.exec(h ?? "");
  return m ? Number(m[1]) + 1 : 0;
}
