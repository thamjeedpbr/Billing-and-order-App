import "server-only";
import { withPrincipal } from "@/lib/auth/session";
import { sessionFor } from "./auth";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { getControlDb, schema as s } from "@/lib/db/client";
import { sign, verify } from "@/lib/auth/signing";
import { displayPrefix, newToken, sha256Hex, TOKEN_PREFIX } from "./tokens";
import {
  ACCESS_TTL_S, b64url, CHALLENGE_RE, clientDisplay, CODE_TTL_S, pkceMatches, REFRESH_GRACE_S, REFRESH_TTL_S, redirectUriProblem, scopeFor, TICKET_TTL_S,
} from "./oauth-rules";

/**
 * docs/26 slice 2 — the OAuth 2.1 authorization server behind the connector: dynamic client registration, the consent
 * ticket, authorization codes, token exchange with refresh-token rotation and replay detection, revocation. Rows live
 * in the control database (lib/db/schema/ai.ts); tokens and codes are stored only as SHA-256 hashes.
 */
export type OAuthError = { error: string; error_description: string; status?: number };
const oerr = (error: string, error_description: string, status = 400): OAuthError => ({ error, error_description, status });

export type Client = typeof s.oauthClients.$inferSelect;

export async function findClient(clientId: string | null | undefined): Promise<Client | null> {
  if (!clientId || clientId.length > 80) return null;
  const db = await getControlDb();
  const [c] = await db.select().from(s.oauthClients).where(eq(s.oauthClients.clientId, clientId)).limit(1);
  return c && !c.blockedAt ? c : null; // a blocked app (Super admin › AI assistants) is unknown everywhere: authorize, token, revoke
}

// ---------------------------------------------------------------- registration (RFC 7591)

const AUTH_METHODS = ["none", "client_secret_post", "client_secret_basic"] as const;

export async function registerClient(body: unknown, ip: string | null): Promise<{ status: number; json: Record<string, unknown> }> {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.filter((u): u is string => typeof u === "string") : [];
  if (!uris.length || uris.length > 10) return { status: 400, json: { error: "invalid_redirect_uri", error_description: "redirect_uris: 1 to 10 addresses" } };
  for (const u of uris) {
    const why = u.length > 500 ? "too long" : redirectUriProblem(u);
    if (why) return { status: 400, json: { error: "invalid_redirect_uri", error_description: `${u}: ${why}` } };
  }
  const method = (typeof b.token_endpoint_auth_method === "string" ? b.token_endpoint_auth_method : "none") as (typeof AUTH_METHODS)[number];
  if (!AUTH_METHODS.includes(method)) return { status: 400, json: { error: "invalid_client_metadata", error_description: `token_endpoint_auth_method must be one of ${AUTH_METHODS.join(", ")}` } };
  const grants = Array.isArray(b.grant_types) ? b.grant_types : ["authorization_code", "refresh_token"];
  if (grants.some((g) => g !== "authorization_code" && g !== "refresh_token")) return { status: 400, json: { error: "invalid_client_metadata", error_description: "grant_types: authorization_code and refresh_token only" } };
  const responses = Array.isArray(b.response_types) ? b.response_types : ["code"];
  if (responses.some((r) => r !== "code")) return { status: 400, json: { error: "invalid_client_metadata", error_description: "response_types: code only" } };
  const name = (typeof b.client_name === "string" ? b.client_name : "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 100) || "AI app";
  const clientUri = typeof b.client_uri === "string" && /^https:\/\//.test(b.client_uri) ? b.client_uri.slice(0, 300) : null;

  const clientId = `bo_cli_${b64url(crypto.getRandomValues(new Uint8Array(18)))}`;
  const secret = method === "none" ? null : `bo_cls_${b64url(crypto.getRandomValues(new Uint8Array(32)))}`;
  const db = await getControlDb();
  const [row] = await db.insert(s.oauthClients).values({ clientId, secretHash: secret ? await sha256Hex(secret) : null, name, redirectUris: uris, authMethod: method, clientUri, registrationIp: ip }).returning();
  return {
    status: 201,
    json: {
      client_id: clientId, ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(row!.createdAt.getTime() / 1000),
      client_name: name, redirect_uris: uris, token_endpoint_auth_method: method, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
      ...(clientUri ? { client_uri: clientUri } : {}),
    },
  };
}

// ---------------------------------------------------------------- consent ticket

/** What /oauth/authorize checked, carried to the consent page: signed, so it can't be edited on the way. */
export type Ticket = { c: string; r: string; ch: string; st: string | null; a: "read" | "write"; res: string | null; exp: number };

export async function makeTicket(t: Omit<Ticket, "exp">): Promise<string> {
  const body = b64url(new TextEncoder().encode(JSON.stringify({ ...t, exp: Math.floor(Date.now() / 1000) + TICKET_TTL_S })));
  return `${body}.${await sign("oauth-ticket", body)}`;
}

export async function readTicket(ticket: string | null | undefined): Promise<Ticket | null> {
  const [body, mac] = (ticket ?? "").split(".");
  // a 4096-character state (authorize) plus the rest, base64: under 8000
  if (!body || !mac || body.length > 8000 || !(await verify("oauth-ticket", body, mac))) return null;
  try {
    const t = JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/"))) as Ticket;
    return t.exp > Date.now() / 1000 ? t : null;
  } catch { return null; }
}

/** Where to send the browser back: the client's redirect URI with these parameters added. */
export function backTo(redirectUri: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u.toString();
}

// ---------------------------------------------------------------- authorization codes

export async function issueCode(t: Ticket, who: { businessId: number; userId: number; authUserId: string }, access: "read" | "write"): Promise<string> {
  const code = newToken(TOKEN_PREFIX.code);
  const db = await getControlDb();
  await db.insert(s.oauthCodes).values({
    codeHash: await sha256Hex(code), clientId: t.c, businessId: who.businessId, userId: who.userId, authUserId: who.authUserId,
    redirectUri: t.r, codeChallenge: t.ch, access, resource: t.res, expiresAt: new Date(Date.now() + CODE_TTL_S * 1000),
  });
  return code;
}

// ---------------------------------------------------------------- token endpoint

export type TokenResponse = { access_token: string; token_type: "Bearer"; expires_in: number; refresh_token: string; scope: string };

/** Client authentication: public clients send only client_id; confidential ones their secret (post or basic). */
export async function authenticateClient(form: Record<string, string>, authorization: string | null): Promise<Client | OAuthError> {
  let id = form.client_id ?? null, secret = form.client_secret ?? null;
  const basic = /^Basic\s+(\S+)$/i.exec(authorization ?? "");
  if (basic) {
    try {
      const [u, p] = atob(basic[1]!).split(":");
      id = decodeURIComponent(u ?? ""); secret = decodeURIComponent(p ?? "");
    } catch { return oerr("invalid_client", "Malformed Basic credentials", 401); }
  }
  const c = await findClient(id);
  if (!c) return oerr("invalid_client", "Unknown client — register again", 401);
  if (c.secretHash) {
    if (!secret || (await sha256Hex(secret)) !== c.secretHash) return oerr("invalid_client", "Wrong client secret", 401);
  }
  return c;
}

async function tokenPair() {
  const access = newToken(TOKEN_PREFIX.access), refresh = newToken(TOKEN_PREFIX.refresh);
  return { access, refresh, accessHash: await sha256Hex(access), refreshHash: await sha256Hex(refresh) };
}
const expiries = () => ({ accessExpiresAt: new Date(Date.now() + ACCESS_TTL_S * 1000), refreshExpiresAt: new Date(Date.now() + REFRESH_TTL_S * 1000) });

export async function exchangeCode(client: Client, form: Record<string, string>, resourceUrl: string): Promise<TokenResponse | OAuthError> {
  const code = form.code, verifier = form.code_verifier, redirectUri = form.redirect_uri;
  if (!code || !verifier) return oerr("invalid_request", "code and code_verifier are required");
  const db = await getControlDb();
  const hash = await sha256Hex(code);
  // one use: only the first exchange flips used_at
  const [row] = await db.update(s.oauthCodes).set({ usedAt: new Date() }).where(and(eq(s.oauthCodes.codeHash, hash), isNull(s.oauthCodes.usedAt))).returning();
  if (!row) {
    // presented again: whatever it was exchanged for is cut off (RFC 6749 §4.1.2)
    const [used] = await db.select({ connectionId: s.oauthCodes.connectionId }).from(s.oauthCodes).where(eq(s.oauthCodes.codeHash, hash));
    if (used?.connectionId) await db.update(s.aiConnections).set({ revokedAt: new Date(), revokedReason: "Sign-in code used twice", updatedAt: new Date() }).where(and(eq(s.aiConnections.id, used.connectionId), isNull(s.aiConnections.revokedAt)));
    return oerr("invalid_grant", "The code was already used or is unknown");
  }
  if (row.clientId !== client.clientId) return oerr("invalid_grant", "The code was issued to another client");
  if (row.expiresAt.getTime() <= Date.now()) return oerr("invalid_grant", "The code has expired — sign in again");
  // may be left out only when the app registered exactly that one address (authorize allowed the same)
  const sentUri = redirectUri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
  if (!sentUri || sentUri !== row.redirectUri) return oerr("invalid_grant", "redirect_uri does not match the one used to sign in");
  if (!CHALLENGE_RE.test(row.codeChallenge) || !(await pkceMatches(verifier, row.codeChallenge))) return oerr("invalid_grant", "PKCE check failed (code_verifier)");
  if (form.resource && form.resource !== resourceUrl && form.resource !== row.resource) return oerr("invalid_target", `resource must be ${resourceUrl}`);

  const t = await tokenPair();
  const name = clientDisplay(client.name, client.redirectUris).title;
  const [conn] = await db.insert(s.aiConnections).values({
    businessId: row.businessId, userId: row.userId, authUserId: row.authUserId, clientId: client.clientId, name, type: "oauth", access: row.access,
    tokenPrefix: displayPrefix(t.access), accessTokenHash: t.accessHash, refreshTokenHash: t.refreshHash, ...expiries(),
  }).returning({ id: s.aiConnections.id });
  await db.update(s.oauthCodes).set({ connectionId: conn!.id }).where(eq(s.oauthCodes.id, row.id));
  await db.update(s.oauthClients).set({ lastUsedAt: new Date() }).where(eq(s.oauthClients.id, client.id));
  return { access_token: t.access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: t.refresh, scope: scopeFor(row.access) };
}

/**
 * Refresh-token rotation: every use gives a new pair and the old refresh token becomes "previous". The previous one
 * still works for REFRESH_GRACE_S (a client retrying a request whose answer it lost); after that, seeing it again means
 * it was copied — the whole connection is revoked.
 */
export async function refreshTokens(client: Client, form: Record<string, string>): Promise<TokenResponse | OAuthError> {
  const presented = form.refresh_token;
  if (!presented) return oerr("invalid_request", "refresh_token is required");
  const db = await getControlDb();
  const hash = await sha256Hex(presented);
  const [conn] = await db.select().from(s.aiConnections)
    .where(and(eq(s.aiConnections.type, "oauth"), or(eq(s.aiConnections.refreshTokenHash, hash), eq(s.aiConnections.prevRefreshTokenHash, hash)))).limit(1);
  if (!conn || conn.revokedAt) return oerr("invalid_grant", "Unknown or revoked refresh token — sign in again");
  if (conn.clientId !== client.clientId) return oerr("invalid_grant", "The refresh token was issued to another client");
  if (conn.refreshExpiresAt && conn.refreshExpiresAt.getTime() <= Date.now()) return oerr("invalid_grant", "The refresh token has expired — sign in again");

  // the user must still be able to use an assistant (switched off, role lost ai.connect, module or business off):
  // /mcp checks this on every call too, but a refused user shouldn't keep minting tokens for 90 days
  if (!(await stillAllowed(conn))) return oerr("invalid_grant", "This user can no longer connect AI assistants — ask an admin, then sign in again.");

  const isPrevious = conn.refreshTokenHash !== hash;
  if (isPrevious) {
    const age = conn.refreshRotatedAt ? (Date.now() - conn.refreshRotatedAt.getTime()) / 1000 : Infinity;
    if (age > REFRESH_GRACE_S) {
      await db.update(s.aiConnections).set({ revokedAt: new Date(), revokedReason: "An old sign-in token was used again (copied?)", updatedAt: new Date() }).where(eq(s.aiConnections.id, conn.id));
      return oerr("invalid_grant", "This refresh token was already used — the connection was closed for safety. Sign in again.");
    }
  }
  const t = await tokenPair();
  // conditional on the row not having moved since we read it, so two refreshes at once can't both win
  const [ok] = await db.update(s.aiConnections).set({
    accessTokenHash: t.accessHash, tokenPrefix: displayPrefix(t.access), refreshTokenHash: t.refreshHash,
    ...(isPrevious ? {} : { prevRefreshTokenHash: hash, refreshRotatedAt: new Date() }),
    ...expiries(), updatedAt: new Date(),
  }).where(and(eq(s.aiConnections.id, conn.id), isNull(s.aiConnections.revokedAt), conn.refreshTokenHash ? eq(s.aiConnections.refreshTokenHash, conn.refreshTokenHash) : sql`false`)).returning({ id: s.aiConnections.id });
  if (!ok) return oerr("invalid_grant", "The token was refreshed at the same moment by another request — use the newest one");
  return { access_token: t.access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: t.refresh, scope: scopeFor(conn.access) };
}

async function stillAllowed(conn: typeof s.aiConnections.$inferSelect): Promise<boolean> {
  try {
    return await withPrincipal({ authUserId: conn.authUserId, via: "mcp", connectionId: conn.id }, async () => (await sessionFor(conn)).ok);
  } catch { return false; } // the business's database is off or unavailable
}

/** RFC 7009: any access or refresh token of the connection closes it. Unknown tokens are not an error. */
export async function revokeToken(token: string | undefined, clientId: string | null): Promise<void> {
  if (!token || token.length > 200) return;
  const hash = await sha256Hex(token);
  const db = await getControlDb();
  await db.update(s.aiConnections).set({ revokedAt: new Date(), revokedReason: "Disconnected by the AI app", updatedAt: new Date() }).where(and(
    isNull(s.aiConnections.revokedAt),
    or(eq(s.aiConnections.accessTokenHash, hash), eq(s.aiConnections.refreshTokenHash, hash), eq(s.aiConnections.prevRefreshTokenHash, hash)),
    // a client may revoke only its own connections; a personal token can be revoked by whoever holds it
    clientId ? or(eq(s.aiConnections.clientId, clientId), isNull(s.aiConnections.clientId)) : sql`true`,
  ));
}

/** The body of a token / revoke request: form-encoded per the spec, JSON accepted too. */
export async function readForm(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get("content-type") ?? "";
  const out: Record<string, string> = {};
  try {
    if (type.includes("application/json")) {
      const j = (await req.json()) as Record<string, unknown>;
      for (const [k, v] of Object.entries(j ?? {})) if (typeof v === "string") out[k] = v;
    } else {
      for (const [k, v] of new URLSearchParams(await req.text())) out[k] = v;
    }
  } catch { /* empty body */ }
  return out;
}
