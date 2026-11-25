import "server-only";
import { eq, sql } from "drizzle-orm";
import { can, getSession, type Session } from "@/lib/auth/session";
import { getControlDb, schema as s } from "@/lib/db/client";
import { looksLikeToken, sha256Hex } from "./tokens";
import type { AuditRow } from "./tools";

/**
 * docs/26 — who an MCP request is. The bearer token is hashed and looked up in the control database (before any
 * business database is chosen); the request then runs as that connection's login (`withPrincipal`), and the session
 * must still be the same user, in the same business, allowed to sign in and holding `ai.connect` (which is off with
 * the module). Any change there — user switched off, role changed, module or plan turned off — cuts the assistant off
 * on its next call.
 */
export type Connection = typeof s.aiConnections.$inferSelect;
export type Refusal = { ok: false; status: 401 | 403; error: string; message: string };

const refuse = (status: 401 | 403, error: string, message: string): Refusal => ({ ok: false, status, error, message });

export function bearer(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(\S+)\s*$/i.exec(h);
  return m ? m[1]! : null;
}

export async function findConnection(token: string | null): Promise<{ ok: true; conn: Connection } | Refusal> {
  if (!token) return refuse(401, "no_token", "Sign in to connect this assistant.");
  if (!looksLikeToken(token)) return refuse(401, "invalid_token", "This is not a Billing & Order connector token.");
  const db = await getControlDb();
  const [conn] = await db.select().from(s.aiConnections).where(eq(s.aiConnections.accessTokenHash, await sha256Hex(token))).limit(1);
  if (!conn) return refuse(401, "invalid_token", "Unknown or replaced token. Connect the assistant again.");
  if (conn.revokedAt) return refuse(401, "invalid_token", "This assistant was disconnected. Connect it again from Settings › AI assistants.");
  if (conn.accessExpiresAt && conn.accessExpiresAt.getTime() <= Date.now()) return refuse(401, "invalid_token", "The token has expired.");
  return { ok: true, conn };
}

/** Run inside withPrincipal(conn): the session the token stands for, or why not. */
export async function sessionFor(conn: Connection): Promise<{ ok: true; session: Session } | Refusal> {
  const session = await getSession();
  if (!session || !session.business) return refuse(401, "invalid_token", "This user can no longer sign in.");
  if (session.user.id !== conn.userId || session.business.id !== conn.businessId) return refuse(401, "invalid_token", "This token belongs to another account.");
  if (!can(session, "ai.connect")) {
    return refuse(403, "insufficient_scope", session.business.enabledModules?.ai
      ? "Your role may no longer connect AI assistants (permission ai.connect). An admin can grant it in Settings › Roles."
      : "AI assistants are switched off for this business. An admin can switch them on in Settings › Business.");
  }
  return { ok: true, session };
}

/** One audit row per tool call (never bodies) + the connection's call count; last-used moves at most once a minute. */
export async function recordUsage(conn: Connection, req: Request, rows: AuditRow[]) {
  const stale = !conn.lastUsedAt || Date.now() - conn.lastUsedAt.getTime() > 60_000;
  if (!rows.length && !stale) return;
  const db = await getControlDb();
  if (rows.length) {
    await db.insert(s.aiToolCalls).values(rows.map((r) => ({ connectionId: conn.id, businessId: conn.businessId, userId: conn.userId, tool: r.tool, target: r.target, isError: r.isError, error: r.error, durationMs: r.durationMs, inputHash: r.inputHash ?? null, result: r.result ?? null })));
  }
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  await db.update(s.aiConnections).set({
    callsCount: sql`${s.aiConnections.callsCount} + ${rows.length}`,
    ...(stale ? { lastUsedAt: new Date(), lastUsedIp: ip, lastUserAgent: req.headers.get("user-agent")?.slice(0, 200) ?? null } : {}),
  }).where(eq(s.aiConnections.id, conn.id));
}
