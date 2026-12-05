"use server";
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { action, sessionAction, AppError } from "@/lib/actions";
import { assertServerSession, can, ForbiddenError, type Session } from "@/lib/auth/session";
import { getControlDb, getDb, schema as s } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";
import { displayPrefix, newToken, sha256Hex, TOKEN_PREFIX } from "@/lib/mcp/tokens";
import { clientDisplay, WEB_CHATS, webChatFor, type WebChatKey } from "@/lib/mcp/oauth-rules";
import { CHANGE_ACTIONS, describeCall, refLink, type Kind } from "@/lib/mcp/activity";
import { REPORTS } from "@/lib/reports/registry";

/**
 * docs/26 — Settings › AI assistants: personal access tokens (for clients that take a header, e.g. Claude Code) and the
 * list of connected assistants. A user sees and disconnects their own; `ai.manage` sees and disconnects everyone's in
 * the business. The rows live in the control database (lib/db/schema/ai.ts).
 */

export type AiConnectionRow = {
  id: number; name: string; type: "oauth" | "token"; access: "read" | "write"; tokenPrefix: string; userId: number; userName: string;
  createdAt: Date; lastUsedAt: Date | null; callsCount: number; expiresAt: Date | null; revokedAt: Date | null; revokedReason: string | null;
  /** Past its end and not disconnected: it can't be used, nor renewed — connect again. */
  expired: boolean;
  /** OAuth only: where the app signs in from (`claude.ai`, `this computer`) and whether its name matches that place. */
  clientHost: string | null; clientVerified: boolean;
  /** The last 30 days, from the audit rows. */
  calls30: number; changes30: number; refused30: number;
};

const DAYS_30 = () => new Date(Date.now() - 30 * 86_400_000);

/** Calls / changes / refusals in the last 30 days, per connection (control database). Not exported: every export of a "use server" file is a callable action. */
async function usage30(connectionIds: number[]): Promise<Map<number, { calls: number; changes: number; refused: number }>> {
  const out = new Map<number, { calls: number; changes: number; refused: number }>();
  if (!connectionIds.length) return out;
  const t = s.aiToolCalls;
  const rows = await (await getControlDb()).select({
    id: t.connectionId,
    calls: sql<number>`count(*)::int`,
    changes: sql<number>`(count(*) filter (where ${t.tool} = 'call_action' and not ${t.isError} and ${inArray(t.target, CHANGE_ACTIONS)}))::int`,
    // "was NOT run" is a change waiting for the user's yes, not a refusal (lib/mcp/activity.ts)
    refused: sql<number>`(count(*) filter (where ${t.isError} and coalesce(${t.error}, '') not like '%was NOT run%'))::int`,
  }).from(t).where(and(inArray(t.connectionId, connectionIds), gte(t.createdAt, DAYS_30()))).groupBy(t.connectionId);
  for (const r of rows) out.set(r.id, { calls: r.calls, changes: r.changes, refused: r.refused });
  return out;
}

/** The connection a user may act on: their own, or anyone's in the business with ai.manage. */
async function ownConnection(session: Session, id: number) {
  const db = await getControlDb();
  const [c] = await db.select().from(s.aiConnections).where(and(eq(s.aiConnections.id, id), eq(s.aiConnections.businessId, session.business!.id)));
  if (!c) throw new AppError("That assistant isn't in this business");
  if (c.userId !== session.user.id && !can(session, "ai.manage")) throw new ForbiddenError("ai.manage");
  return c;
}

export const createPersonalToken = action({
  schema: z.object({
    name: z.string().trim().min(1, "Give it a name, e.g. Claude Code on my laptop").max(60),
    access: z.enum(["read", "write"]),
    expiresInDays: z.coerce.number().int().min(0).max(365).default(90),
  }),
  permission: "ai.connect",
  run: async (input, session) => {
    if (isDesktop()) throw new AppError("Connect assistants from the website: Settings › AI assistants.");
    // a super admin using "Log in as" must not walk away with a token for that user
    if (session.impersonatedBy) throw new AppError("Sign in as yourself to connect an assistant — not while using Log in as.");
    const token = newToken(TOKEN_PREFIX.personal);
    const db = await getControlDb();
    const [row] = await db.insert(s.aiConnections).values({
      businessId: session.business!.id, userId: session.user.id, authUserId: session.user.authUserId, name: input.name, type: "token", access: input.access,
      tokenPrefix: displayPrefix(token), accessTokenHash: await sha256Hex(token),
      accessExpiresAt: input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null,
    }).returning({ id: s.aiConnections.id });
    revalidatePath("/settings/ai");
    return { id: row!.id, token };
  },
});

export const revokeAiConnection = sessionAction({
  schema: z.object({ id: z.coerce.number().int().positive() }),
  run: async ({ id }, session) => {
    const c = await ownConnection(session, id);
    if (c.revokedAt) throw new AppError("Already disconnected");
    const db = await getControlDb();
    await db.update(s.aiConnections).set({
      revokedAt: new Date(), revokedBy: session.user.id, updatedAt: new Date(),
      revokedReason: c.userId === session.user.id ? null : "Disconnected by an admin of the business",
    }).where(and(eq(s.aiConnections.id, id), isNull(s.aiConnections.revokedAt)));
    revalidatePath("/settings/ai");
    return { ok: true };
  },
});

/**
 * Read & write → Read only, at once (the next call reads the row). Only ever down: going up needs the user to sign in
 * again and tick Read & write on the consent page, or a new token — an admin can't hand someone's assistant more.
 */
export const makeAiReadOnly = sessionAction({
  schema: z.object({ id: z.coerce.number().int().positive() }),
  run: async ({ id }, session) => {
    const c = await ownConnection(session, id);
    if (c.revokedAt) throw new AppError("It's disconnected already");
    if (c.access === "read") return { ok: true };
    await (await getControlDb()).update(s.aiConnections).set({ access: "read", updatedAt: new Date() }).where(eq(s.aiConnections.id, id));
    revalidatePath("/settings/ai");
    return { ok: true };
  },
});

/** access null: not known here (the desktop app — the connections are kept on the website). */
export type WebChat = { key: WebChatKey; label: string; url: string; access: "read" | "write" | null; lastUsedAt: Date | null };

/**
 * The top band's AI button (docs/26): the chat websites this user has connected to their own login and can still use —
 * ChatGPT, Claude, Gemini … — newest use first, one per app. None → the button opens Settings › AI assistants.
 */
export const myWebChats = action({
  schema: z.object({}),
  permission: "ai.connect",
  run: async (_input, session): Promise<WebChat[]> => {
    // the desktop app has no record of the connections (they are made and kept on the website): offer every chat site;
    // the one already connected there answers with the shop's data, the others ask to connect
    if (isDesktop()) return (Object.keys(WEB_CHATS) as WebChatKey[]).map((key) => ({ key, label: WEB_CHATS[key].label, url: WEB_CHATS[key].url, access: null, lastUsedAt: null }));
    const db = await getControlDb();
    const rows = await db.select({ clientId: s.aiConnections.clientId, access: s.aiConnections.access, lastUsedAt: s.aiConnections.lastUsedAt, createdAt: s.aiConnections.createdAt, until: s.aiConnections.refreshExpiresAt })
      .from(s.aiConnections)
      .where(and(eq(s.aiConnections.businessId, session.business!.id), eq(s.aiConnections.userId, session.user.id), eq(s.aiConnections.type, "oauth"), isNull(s.aiConnections.revokedAt)));
    const live = rows.filter((r) => r.clientId && (!r.until || r.until.getTime() > Date.now()));
    const ids = [...new Set(live.map((r) => r.clientId!))];
    if (!ids.length) return [];
    const clients = await db.select({ clientId: s.oauthClients.clientId, name: s.oauthClients.name, uris: s.oauthClients.redirectUris, blockedAt: s.oauthClients.blockedAt }).from(s.oauthClients).where(inArray(s.oauthClients.clientId, ids));
    const best = new Map<WebChatKey, WebChat>();
    const when = (r: { lastUsedAt: Date | null; createdAt: Date }) => (r.lastUsedAt ?? r.createdAt).getTime();
    for (const r of live) {
      const cl = clients.find((c) => c.clientId === r.clientId);
      const key = cl && !cl.blockedAt ? webChatFor(cl.name, cl.uris) : null;
      if (!key) continue;
      const have = best.get(key);
      if (have && (have.lastUsedAt?.getTime() ?? 0) >= when(r)) continue;
      best.set(key, { key, label: WEB_CHATS[key].label, url: WEB_CHATS[key].url, access: r.access, lastUsedAt: r.lastUsedAt ?? r.createdAt });
    }
    return [...best.values()].sort((a, b) => (b.lastUsedAt?.getTime() ?? 0) - (a.lastUsedAt?.getTime() ?? 0));
  },
});

export type AiActivityEvent = { id: number; at: Date; kind: Kind; text: string; detail: string | null; ref: { label: string; href: string | null } | null };
export type AiActivity = {
  connection: AiConnectionRow; lastUsedIp: string | null; lastUserAgent: string | null;
  events: AiActivityEvent[]; filter: "all" | "changes" | "refused";
};

/** Settings › AI assistants › Activity: the facts and the last 100 calls in plain words, with links to what changes made. */
export const aiConnectionActivity = sessionAction({
  schema: z.object({ id: z.coerce.number().int().positive(), filter: z.enum(["all", "changes", "refused"]).default("all") }),
  run: async ({ id, filter }, session): Promise<AiActivity> => {
    const c = await ownConnection(session, id);
    const t = s.aiToolCalls;
    const where = filter === "changes" ? and(eq(t.connectionId, id), eq(t.tool, "call_action"), inArray(t.target, CHANGE_ACTIONS))
      : filter === "refused" ? and(eq(t.connectionId, id), eq(t.isError, true))
      : eq(t.connectionId, id);
    const rows = await (await getControlDb()).select().from(t).where(where).orderBy(desc(t.id)).limit(100);
    const labels = await refLabels(session.business!.id, rows.map((r) => r.result));
    const title = (k: string) => REPORTS.find((r) => r.slug === k)?.title ?? null;
    const [row] = await rowsFor(session, [c]);
    return {
      connection: row!, lastUsedIp: c.lastUsedIp, lastUserAgent: c.lastUserAgent, filter,
      events: rows.map((r) => {
        const d = describeCall(r, title);
        const link = refLink(r.result);
        return { id: r.id, at: r.createdAt, ...d, ref: link ? { label: labels.get(r.result!) ?? link.type.replace(/_/g, " ") + " " + link.id, href: link.href } : null };
      }),
    };
  },
});

/** `sale:40` → "INV-26-0142", `contact:12` → "Ravi Kumar" … from the business's database. */
async function refLabels(bid: number, refs: (string | null)[]): Promise<Map<string, string>> {
  const by = new Map<string, number[]>();
  for (const r of refs) { const l = refLink(r); if (l) by.set(l.type, [...(by.get(l.type) ?? []), l.id]); }
  const out = new Map<string, string>();
  if (!by.size) return out;
  const db = await getDb();
  const DOC = ["sale", "sale_return", "purchase", "purchase_return", "sales_order", "stock_adjustment", "stock_transfer", "expense"];
  const docIds = DOC.flatMap((k) => by.get(k) ?? []);
  const put = (type: string, rows: { id: number; label: string | null }[]) => { for (const r of rows) if (r.label) out.set(`${type}:${r.id}`, r.label); };
  if (docIds.length) {
    const rows = await db.select({ id: s.documents.id, type: s.documents.type, label: s.documents.docNo }).from(s.documents).where(and(eq(s.documents.businessId, bid), inArray(s.documents.id, docIds)));
    for (const r of rows) if (r.label) out.set(`${r.type}:${r.id}`, r.label);
  }
  if (by.get("contact")) put("contact", await db.select({ id: s.contacts.id, label: s.contacts.displayName }).from(s.contacts).where(and(eq(s.contacts.businessId, bid), inArray(s.contacts.id, by.get("contact")!))));
  if (by.get("product")) put("product", await db.select({ id: s.products.id, label: s.products.name }).from(s.products).where(and(eq(s.products.businessId, bid), inArray(s.products.id, by.get("product")!))));
  if (by.get("repair")) put("repair", await db.select({ id: s.repairJobs.id, label: s.repairJobs.jobNo }).from(s.repairJobs).where(and(eq(s.repairJobs.businessId, bid), inArray(s.repairJobs.id, by.get("repair")!))));
  if (by.get("rental")) put("rental", await db.select({ id: s.rentalOrders.id, label: s.rentalOrders.rentNo }).from(s.rentalOrders).where(and(eq(s.rentalOrders.businessId, bid), inArray(s.rentalOrders.id, by.get("rental")!))));
  if (by.get("used_device")) put("used_device", await db.select({ id: s.productSerials.id, label: s.productSerials.serialNumber }).from(s.productSerials).where(and(eq(s.productSerials.businessId, bid), inArray(s.productSerials.id, by.get("used_device")!))));
  return out;
}

/** The page's list: my connections, or with `all` (needs ai.manage) everyone's in the business. Newest first. */
export async function listAiConnections(session: Session, all: boolean): Promise<AiConnectionRow[]> {
  assertServerSession(session);
  if (all && !can(session, "ai.manage")) throw new ForbiddenError("ai.manage");
  const db = await getControlDb();
  const bid = session.business!.id;
  const rows = await db.select().from(s.aiConnections)
    .where(all ? eq(s.aiConnections.businessId, bid) : and(eq(s.aiConnections.businessId, bid), eq(s.aiConnections.userId, session.user.id)))
    .orderBy(desc(s.aiConnections.id)).limit(200);
  return rowsFor(session, rows);
}

async function rowsFor(session: Session, rows: (typeof s.aiConnections.$inferSelect)[]): Promise<AiConnectionRow[]> {
  const bid = session.business!.id;
  const ids = [...new Set(rows.map((r) => r.userId))];
  const users = ids.length ? await (await getDb()).select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName }).from(s.users).where(and(eq(s.users.businessId, bid), inArray(s.users.id, ids))) : [];
  const name = (uid: number) => { const u = users.find((x) => x.id === uid); return u ? `${u.first} ${u.last ?? ""}`.trim() : `User ${uid}`; };
  const clientIds = [...new Set(rows.map((r) => r.clientId).filter((x): x is string => !!x))];
  const clients = clientIds.length ? await (await getControlDb()).select({ clientId: s.oauthClients.clientId, name: s.oauthClients.name, uris: s.oauthClients.redirectUris }).from(s.oauthClients).where(inArray(s.oauthClients.clientId, clientIds)) : [];
  const used = await usage30(rows.map((r) => r.id));
  return rows.map((r) => {
    const cl = clients.find((x) => x.clientId === r.clientId);
    const shown = cl ? clientDisplay(cl.name, cl.uris) : null;
    const u = used.get(r.id);
    const until = r.type === "token" ? r.accessExpiresAt : r.refreshExpiresAt;
    return {
      expired: !r.revokedAt && !!until && until.getTime() <= Date.now(),
      id: r.id, name: r.name, type: r.type, access: r.access, tokenPrefix: r.tokenPrefix, userId: r.userId, userName: name(r.userId),
      createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, callsCount: r.callsCount,
      expiresAt: r.type === "token" ? r.accessExpiresAt : r.refreshExpiresAt, revokedAt: r.revokedAt, revokedReason: r.revokedReason,
      clientHost: shown?.host ?? null, clientVerified: shown?.verified ?? false,
      calls30: u?.calls ?? 0, changes30: u?.changes ?? 0, refused30: u?.refused ?? 0,
    };
  });
}
