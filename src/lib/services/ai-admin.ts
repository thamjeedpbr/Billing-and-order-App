"use server";
import { and, eq, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AppError, superAction } from "@/lib/actions";
import { requireSuperAdmin } from "@/lib/auth/session";
import { getControlDb, schema as s } from "@/lib/db/client";
import { clientDisplay } from "@/lib/mcp/oauth-rules";
import { CHANGE_ACTIONS } from "@/lib/mcp/activity";

/**
 * docs/26 slice 4 — Super admin › AI assistants: every business's assistants at a glance (last 30 days), the AI apps
 * that registered to sign in, and the two levers: Disconnect all (one business) and Block (one app). Everything here is
 * in the control database — no business database is opened.
 */

export type AiAdminBusiness = {
  id: number; name: string; plan: string | null; ownDb: boolean; moduleOn: boolean;
  live: number; write: number; people: number; calls: number; changes: number; refused: number; lastUsedAt: Date | null;
};
export type AiAdminClient = {
  id: number; name: string; host: string; claimed: string; verified: boolean; local: boolean; spoof: boolean;
  connections: number; lastUsedAt: Date | null; createdAt: Date; blockedAt: Date | null; blockedReason: string | null;
};
export type AiAdminOverview = {
  kpis: { using: number; moduleOn: number; live: number; write: number; calls: number; callsBefore: number; changes: number; refused: number; apps: number; unverified: number };
  businesses: AiAdminBusiness[]; clients: AiAdminClient[];
};

const changeList = sql.join(CHANGE_ACTIONS.map((a) => sql`${a}`), sql`, `);

export async function aiAdminOverview(): Promise<AiAdminOverview> {
  await requireSuperAdmin();
  const db = await getControlDb();
  const biz = [...await db.execute<{
    id: number; name: string; plan: string | null; own_db: boolean; module_on: boolean; live: number; write: number; people: number;
    calls: number; changes: number; refused: number; last_used_at: string | null;
  }>(sql`
    with conn as (
      select business_id, count(*)::int as live, (count(*) filter (where access = 'write'))::int as write, count(distinct user_id)::int as people, max(last_used_at) as last_used_at
      from ai_connections where revoked_at is null group by business_id
    ), calls as (
      select business_id, count(*)::int as calls,
        (count(*) filter (where tool = 'call_action' and not is_error and target in (${changeList})))::int as changes,
        (count(*) filter (where is_error and coalesce(error, '') not like '%was NOT run%'))::int as refused
      from ai_tool_calls where created_at >= now() - interval '30 days' group by business_id
    )
    select b.id, b.name, p.name as plan, (td.kind = 'cloud') is true as own_db, coalesce((b.enabled_modules->>'ai')::boolean, false) as module_on,
      coalesce(conn.live, 0) as live, coalesce(conn.write, 0) as write, coalesce(conn.people, 0) as people,
      coalesce(calls.calls, 0) as calls, coalesce(calls.changes, 0) as changes, coalesce(calls.refused, 0) as refused, conn.last_used_at
    from businesses b
      left join conn on conn.business_id = b.id left join calls on calls.business_id = b.id
      left join subscriptions sub on sub.business_id = b.id left join plans p on p.id = sub.plan_id
      left join tenant_databases td on td.business_id = b.id
    where coalesce((b.enabled_modules->>'ai')::boolean, false) or conn.business_id is not null or calls.business_id is not null
    order by coalesce(calls.calls, 0) desc, conn.last_used_at desc nulls last, b.name`)];
  const [{ before }] = [...await db.execute<{ before: number }>(sql`select count(*)::int as before from ai_tool_calls where created_at >= now() - interval '60 days' and created_at < now() - interval '30 days'`)] as [{ before: number }];

  const rawClients = [...await db.execute<{ id: number; name: string; redirect_uris: string[]; created_at: string; last_used_at: string | null; blocked_at: string | null; blocked_reason: string | null; connections: number }>(sql`
    select c.id, c.name, c.redirect_uris, c.created_at, c.last_used_at, c.blocked_at, c.blocked_reason,
      (select count(*)::int from ai_connections a where a.client_id = c.client_id and a.revoked_at is null) as connections
    from oauth_clients c order by c.last_used_at desc nulls last, c.id desc limit 200`)];
  const clients: AiAdminClient[] = rawClients.map((c) => {
    const d = clientDisplay(c.name, c.redirect_uris ?? []);
    return {
      id: c.id, name: d.title, host: d.host, claimed: d.claimed, verified: d.verified, local: d.local, spoof: d.title.startsWith("Unverified app"),
      connections: c.connections, lastUsedAt: c.last_used_at ? new Date(c.last_used_at) : null, createdAt: new Date(c.created_at),
      blockedAt: c.blocked_at ? new Date(c.blocked_at) : null, blockedReason: c.blocked_reason,
    };
  });

  const businesses: AiAdminBusiness[] = biz.map((b) => ({
    id: Number(b.id), name: b.name, plan: b.plan, ownDb: !!b.own_db, moduleOn: !!b.module_on,
    live: b.live, write: b.write, people: b.people, calls: b.calls, changes: b.changes, refused: b.refused, lastUsedAt: b.last_used_at ? new Date(b.last_used_at) : null,
  }));
  const sum = (k: "live" | "write" | "calls" | "changes" | "refused") => businesses.reduce((a, b) => a + b[k], 0);
  return {
    kpis: {
      using: businesses.filter((b) => b.live > 0).length, moduleOn: businesses.filter((b) => b.moduleOn).length,
      live: sum("live"), write: sum("write"), calls: sum("calls"), callsBefore: before, changes: sum("changes"), refused: sum("refused"),
      apps: clients.filter((c) => !c.blockedAt).length, unverified: clients.filter((c) => c.spoof && !c.blockedAt).length,
    },
    businesses, clients,
  };
}

const reason = z.string().trim().min(3, "Say why — it goes in the log").max(200);

/** Close every assistant of one business at once (a lost laptop, a worried owner). Logged with the reason. */
export const disconnectAllForBusiness = superAction({
  schema: z.object({ businessId: z.coerce.number().int().positive(), reason }),
  run: async ({ businessId, reason }, session) => {
    const db = await getControlDb();
    return db.transaction(async (tx) => {
      const closed = await tx.update(s.aiConnections).set({ revokedAt: new Date(), revokedReason: `Super admin: ${reason}`, updatedAt: new Date() })
        .where(and(eq(s.aiConnections.businessId, businessId), isNull(s.aiConnections.revokedAt))).returning({ id: s.aiConnections.id });
      if (!closed.length) throw new AppError("Nothing to disconnect — no assistant is connected in this business");
      await tx.insert(s.auditLogs).values({ businessId, userId: session.user.id, entity: "ai_connection", entityId: businessId, action: "disconnected_all", changes: { count: closed.length, reason } });
      revalidatePath("/admin/ai");
      return { count: closed.length };
    });
  },
});

/** Block an AI app: it can't sign in again anywhere (findClient), and every connection it holds is closed. Logged. */
export const blockAiClient = superAction({
  schema: z.object({ id: z.coerce.number().int().positive(), reason }),
  run: async ({ id, reason }, session) => {
    const db = await getControlDb();
    return db.transaction(async (tx) => {
      const [c] = await tx.select().from(s.oauthClients).where(eq(s.oauthClients.id, id)).for("update");
      if (!c) throw new AppError("That app isn't registered");
      if (c.blockedAt) throw new AppError("Already blocked");
      await tx.update(s.oauthClients).set({ blockedAt: new Date(), blockedReason: reason }).where(eq(s.oauthClients.id, id));
      const closed = await tx.update(s.aiConnections).set({ revokedAt: new Date(), revokedReason: `AI app blocked: ${reason}`, updatedAt: new Date() })
        .where(and(eq(s.aiConnections.clientId, c.clientId), isNull(s.aiConnections.revokedAt))).returning({ id: s.aiConnections.id });
      const shown = clientDisplay(c.name, c.redirectUris);
      await tx.insert(s.auditLogs).values({ businessId: 0, userId: session.user.id, entity: "oauth_client", entityId: id, action: "blocked", changes: { name: shown.title, host: shown.host, reason, connections: closed.length } });
      revalidatePath("/admin/ai");
      return { connections: closed.length };
    });
  },
});

/** Undo a block: the app may sign in again (connections it had stay closed — each user signs in afresh). */
export const unblockAiClient = superAction({
  schema: z.object({ id: z.coerce.number().int().positive() }),
  run: async ({ id }, session) => {
    const db = await getControlDb();
    const [c] = await db.update(s.oauthClients).set({ blockedAt: null, blockedReason: null }).where(eq(s.oauthClients.id, id)).returning({ name: s.oauthClients.name, uris: s.oauthClients.redirectUris });
    if (!c) throw new AppError("That app isn't registered");
    await db.insert(s.auditLogs).values({ businessId: 0, userId: session.user.id, entity: "oauth_client", entityId: id, action: "unblocked", changes: { name: clientDisplay(c.name, c.uris).title } });
    revalidatePath("/admin/ai");
    return { ok: true };
  },
});

// ---------------------------------------------------------------- every connection, across businesses

export type AiAdminConnection = {
  id: number; businessId: number; business: string; userId: number; name: string; type: "oauth" | "token"; access: "read" | "write";
  status: "active" | "expired" | "disconnected"; createdAt: Date; lastUsedAt: Date | null; lastUsedIp: string | null; expiresAt: Date | null;
  revokedAt: Date | null; revokedReason: string | null; calls30: number; changes30: number; refused30: number;
};
export type AiAdminConnFilter = { status?: "active" | "expired" | "disconnected" | "all"; access?: "read" | "write" | "all"; type?: "oauth" | "token" | "all"; q?: string; page?: number };
const ADMIN_PAGE = 50;

/** Super admin › AI assistants › Connections: newest first, filtered, 50 a page. Names of people stay in their business's database. */
export async function aiAdminConnections(f: AiAdminConnFilter): Promise<{ rows: AiAdminConnection[]; total: number; calls24: number; errors24: number }> {
  await requireSuperAdmin();
  const db = await getControlDb();
  const expiresAt = sql`case when a.type = 'token' then a.access_expires_at else a.refresh_expires_at end`;
  const statusSql = f.status === "active" ? sql`a.revoked_at is null and (${expiresAt} is null or ${expiresAt} > now())`
    : f.status === "expired" ? sql`a.revoked_at is null and ${expiresAt} <= now()`
    : f.status === "disconnected" ? sql`a.revoked_at is not null` : sql`true`;
  const q = f.q?.trim().slice(0, 60);
  const where = sql`${statusSql}
    ${f.access && f.access !== "all" ? sql`and a.access = ${f.access}` : sql``}
    ${f.type && f.type !== "all" ? sql`and a.type = ${f.type}` : sql``}
    ${q ? sql`and (b.name ilike ${"%" + q + "%"} or a.name ilike ${"%" + q + "%"} or a.token_prefix ilike ${q + "%"})` : sql``}`;
  const page = Math.max(1, Math.min(1000, f.page ?? 1));
  const rows = [...await db.execute<{
    id: number; business_id: number; business: string; user_id: number; name: string; type: "oauth" | "token"; access: "read" | "write";
    created_at: string; last_used_at: string | null; last_used_ip: string | null; expires_at: string | null; revoked_at: string | null; revoked_reason: string | null;
    calls: number; changes: number; refused: number; total: number;
  }>(sql`
    select a.id, a.business_id, b.name as business, a.user_id, a.name, a.type, a.access, a.created_at, a.last_used_at, a.last_used_ip,
      ${expiresAt} as expires_at, a.revoked_at, a.revoked_reason, count(*) over ()::int as total,
      coalesce(u.calls, 0) as calls, coalesce(u.changes, 0) as changes, coalesce(u.refused, 0) as refused
    from ai_connections a join businesses b on b.id = a.business_id
      left join lateral (
        select count(*)::int as calls,
          (count(*) filter (where t.tool = 'call_action' and not t.is_error and t.target in (${changeList})))::int as changes,
          (count(*) filter (where t.is_error and coalesce(t.error, '') not like '%was NOT run%'))::int as refused
        from ai_tool_calls t where t.connection_id = a.id and t.created_at >= now() - interval '30 days'
      ) u on true
    where ${where}
    order by a.last_used_at desc nulls last, a.id desc
    limit ${ADMIN_PAGE} offset ${(page - 1) * ADMIN_PAGE}`)];
  const [day] = [...await db.execute<{ calls: number; errors: number }>(sql`select count(*)::int as calls, (count(*) filter (where is_error))::int as errors from ai_tool_calls where created_at >= now() - interval '1 day'`)];
  const d = (v: string | null) => (v ? new Date(v) : null);
  return {
    total: rows[0]?.total ?? 0, calls24: day?.calls ?? 0, errors24: day?.errors ?? 0,
    rows: rows.map((r) => {
      const exp = d(r.expires_at);
      return {
        id: Number(r.id), businessId: Number(r.business_id), business: r.business, userId: Number(r.user_id), name: r.name, type: r.type, access: r.access,
        status: r.revoked_at ? "disconnected" : exp && exp.getTime() <= Date.now() ? "expired" : "active",
        createdAt: new Date(r.created_at), lastUsedAt: d(r.last_used_at), lastUsedIp: r.last_used_ip, expiresAt: exp,
        revokedAt: d(r.revoked_at), revokedReason: r.revoked_reason, calls30: r.calls, changes30: r.changes, refused30: r.refused,
      };
    }),
  };
}

/** One connection's last 100 calls in plain words (no record names: those are in the business's database). */
export async function aiAdminActivity(id: number) {
  await requireSuperAdmin();
  const { describeCall } = await import("@/lib/mcp/activity");
  const db = await getControlDb();
  const rows = await db.select().from(s.aiToolCalls).where(eq(s.aiToolCalls.connectionId, id)).orderBy(sql`${s.aiToolCalls.id} desc`).limit(100);
  return rows.map((r) => ({ id: r.id, at: r.createdAt, result: r.result, ...describeCall(r) }));
}

/** Close one connection from Super admin, with a reason (logged). */
export const superDisconnect = superAction({
  schema: z.object({ id: z.coerce.number().int().positive(), reason }),
  run: async ({ id, reason }, session) => {
    const db = await getControlDb();
    const [c] = await db.update(s.aiConnections).set({ revokedAt: new Date(), revokedReason: `Super admin: ${reason}`, updatedAt: new Date() })
      .where(and(eq(s.aiConnections.id, id), isNull(s.aiConnections.revokedAt))).returning({ businessId: s.aiConnections.businessId, name: s.aiConnections.name });
    if (!c) throw new AppError("Already disconnected");
    await db.insert(s.auditLogs).values({ businessId: c.businessId, userId: session.user.id, entity: "ai_connection", entityId: id, action: "disconnected", changes: { name: c.name, reason } });
    revalidatePath("/admin/ai");
    return { ok: true };
  },
});
