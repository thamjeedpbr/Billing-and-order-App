"use server";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { action, sessionAction, AppError } from "@/lib/actions";
import { assertServerSession, can, ForbiddenError, type Session } from "@/lib/auth/session";
import { getControlDb, getDb, schema as s } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";
import { displayPrefix, newToken, sha256Hex, TOKEN_PREFIX } from "@/lib/mcp/tokens";

/**
 * docs/26 — Settings › AI assistants: personal access tokens (for clients that take a header, e.g. Claude Code) and the
 * list of connected assistants. A user sees and disconnects their own; `ai.manage` sees and disconnects everyone's in
 * the business. The rows live in the control database (lib/db/schema/ai.ts).
 */

export type AiConnectionRow = {
  id: number; name: string; type: "oauth" | "token"; access: "read" | "write"; tokenPrefix: string; userId: number; userName: string;
  createdAt: Date; lastUsedAt: Date | null; callsCount: number; expiresAt: Date | null; revokedAt: Date | null;
};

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
    const db = await getControlDb();
    const [c] = await db.select({ id: s.aiConnections.id, userId: s.aiConnections.userId }).from(s.aiConnections)
      .where(and(eq(s.aiConnections.id, id), eq(s.aiConnections.businessId, session.business!.id), isNull(s.aiConnections.revokedAt)));
    if (!c) throw new AppError("Already disconnected");
    if (c.userId !== session.user.id && !can(session, "ai.manage")) throw new ForbiddenError("ai.manage");
    await db.update(s.aiConnections).set({ revokedAt: new Date(), revokedBy: session.user.id, updatedAt: new Date() }).where(eq(s.aiConnections.id, id));
    revalidatePath("/settings/ai");
    return { ok: true };
  },
});

/** The page's list: my connections, or with `all` (needs ai.manage) everyone's in the business. Newest first. */
export async function listAiConnections(session: Session, all: boolean): Promise<AiConnectionRow[]> {
  assertServerSession(session);
  if (all && !can(session, "ai.manage")) throw new ForbiddenError("ai.manage");
  const db = await getControlDb();
  const bid = session.business!.id;
  const rows = await db.select().from(s.aiConnections)
    .where(all ? eq(s.aiConnections.businessId, bid) : and(eq(s.aiConnections.businessId, bid), eq(s.aiConnections.userId, session.user.id)))
    .orderBy(desc(s.aiConnections.id)).limit(200);
  const ids = [...new Set(rows.map((r) => r.userId))];
  const users = ids.length ? await (await getDb()).select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName }).from(s.users).where(and(eq(s.users.businessId, bid), inArray(s.users.id, ids))) : [];
  const name = (uid: number) => { const u = users.find((x) => x.id === uid); return u ? `${u.first} ${u.last ?? ""}`.trim() : `User ${uid}`; };
  return rows.map((r) => ({
    id: r.id, name: r.name, type: r.type, access: r.access, tokenPrefix: r.tokenPrefix, userId: r.userId, userName: name(r.userId),
    createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, callsCount: r.callsCount,
    expiresAt: r.type === "token" ? r.accessExpiresAt : r.refreshExpiresAt, revokedAt: r.revokedAt,
  }));
}
