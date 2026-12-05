import "server-only";
import { and, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { getControlDb, getDb, schema as s } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { enqueue } from "@/lib/jobs/queue";
import { notifyWhatsapp } from "@/lib/live";
import { readFile, uploadFile } from "@/lib/files/storage";
import { channelById, channelOfBusiness, driverOf, type WaChannel } from "@/lib/whatsapp/channels";
import { outgoingText } from "@/lib/whatsapp/shape";
import { WaError, type WaInbound, type WaOutgoing, type WaOutgoingBody } from "@/lib/whatsapp/types";

/**
 * docs/31 §B3–B4 — chats in the business's own database. The webhook (`/api/whatsapp/hook/<id>`) hands each event to
 * `ingestEvents` inside `withBusiness()`; files are copied into the business's store by the `whatsapp_media` job, never
 * linked to the provider (its links expire). Staff replies go out through the channel's driver and are kept here too.
 */
export const WINDOW_MS = 24 * 3600_000;
const MEDIA_JOB = "whatsapp_media";
const STATUS_RANK: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3, failed: 4 };

export type Conversation = typeof s.waConversations.$inferSelect;
export type Message = typeof s.waMessages.$inferSelect;

// ───────────────────────────── webhook events ─────────────────────────────

/** The contact whose mobile (or second number) is this WhatsApp number, if there is one. */
async function contactOfNumber(businessId: number, waId: string): Promise<number | null> {
  const db = await getDb();
  const e164 = `+${waId}`;
  const [c] = await db.select({ id: s.contacts.id }).from(s.contacts)
    .where(and(eq(s.contacts.businessId, businessId), isNull(s.contacts.deletedAt), or(eq(s.contacts.mobile, e164), eq(s.contacts.alternateNumber, e164), eq(s.contacts.mobile, waId))))
    .orderBy(desc(s.contacts.isActive), s.contacts.id).limit(1);
  return c?.id ?? null;
}

async function conversationFor(ch: WaChannel, waId: string, name: string | null): Promise<Conversation> {
  const db = await getDb();
  const [row] = await db.insert(s.waConversations).values({ businessId: ch.businessId, channelId: ch.id, waId, name })
    .onConflictDoUpdate({ target: [s.waConversations.businessId, s.waConversations.channelId, s.waConversations.waId], set: { name: sql`coalesce(excluded.name, ${s.waConversations.name})` } })
    .returning();
  if (row && !row.contactId) {
    const contactId = await contactOfNumber(ch.businessId, waId);
    if (contactId) { await db.update(s.waConversations).set({ contactId }).where(eq(s.waConversations.id, row.id)); row.contactId = contactId; }
  }
  return row!;
}

/** Record what a provider's webhook said. Repeats are ignored (each message is unique on its ids). */
export async function ingestEvents(ch: WaChannel, items: WaInbound[]): Promise<{ messages: number; statuses: number }> {
  const db = await getDb();
  let messages = 0, statuses = 0;
  for (const it of items) {
    if (it.kind === "account") {
      const ctl = await getControlDb();
      const bad = /banned|restricted|disconnected|flagged/i.test(`${it.status} ${it.note ?? ""}`);
      await ctl.update(s.waChannels).set({ status: bad ? "error" : "connected", lastError: bad ? `WhatsApp: ${it.status}${it.note ? ` (${it.note})` : ""}` : null, updatedAt: new Date() }).where(eq(s.waChannels.id, ch.id));
      continue;
    }
    if (it.kind === "status") {
      if (!it.providerId && !it.wamid) continue;
      const m = s.waMessages;
      const which = or(...[it.providerId ? eq(m.providerId, it.providerId) : null, it.wamid ? eq(m.wamid, it.wamid) : null].filter((x): x is SQL => x !== null));
      // never backwards: a late "delivered" doesn't undo "read"; "failed" always shows
      const r = await db.update(m).set({ status: it.status, error: it.error, statusAt: it.at, wamid: sql`coalesce(${m.wamid}, ${it.wamid})` })
        .where(and(eq(m.businessId, ch.businessId), which, or(isNull(m.status), inArray(m.status, Object.keys(STATUS_RANK).filter((k) => STATUS_RANK[k]! < STATUS_RANK[it.status]!)))))
        .returning({ id: m.id });
      statuses += r.length;
      continue;
    }
    const conv = await conversationFor(ch, it.waId, it.direction === "in" ? it.name : null);
    const [msg] = await db.insert(s.waMessages).values({
      businessId: ch.businessId, conversationId: conv.id, providerId: it.providerId, wamid: it.wamid, direction: it.direction,
      source: it.direction === "in" ? "customer" : "business_app", type: it.type, body: it.body, payload: it.payload,
      mediaRef: it.media?.ref ?? null, mediaMime: it.media?.mime ?? null, mediaName: it.media?.filename ?? null,
      status: it.direction === "out" ? "sent" : null, sentAt: it.at,
    }).onConflictDoNothing().returning();
    if (!msg) continue;
    messages++;
    const preview = previewOf(msg);
    const c = s.waConversations;
    await db.update(c).set(it.direction === "in"
      ? { lastInboundAt: sql`greatest(${c.lastInboundAt}, ${it.at.toISOString()}::timestamptz)`, lastMessageAt: sql`greatest(${c.lastMessageAt}, ${it.at.toISOString()}::timestamptz)`, lastPreview: preview, unread: sql`${c.unread} + 1`, needsReply: true, status: "open", updatedAt: new Date() }
      : { lastMessageAt: sql`greatest(${c.lastMessageAt}, ${it.at.toISOString()}::timestamptz)`, lastPreview: preview, needsReply: false, updatedAt: new Date() })
      .where(eq(c.id, conv.id));
    if (msg.mediaRef) await enqueue(MEDIA_JOB, { messageId: msg.id, channelId: ch.id }, { businessId: ch.businessId, priority: 3, idempotencyKey: `wa_media:${ch.businessId}:${msg.id}` });
  }
  await (await getControlDb()).update(s.waChannels).set({ lastEventAt: new Date() }).where(eq(s.waChannels.id, ch.id));
  if (messages || statuses) await notifyWhatsapp();
  return { messages, statuses };
}

/** The line a chat shows in the list. */
export function previewOf(m: Pick<Message, "type" | "body" | "direction">): string {
  const label: Record<string, string> = { image: "📷 Photo", audio: "🎤 Voice message", video: "🎬 Video", document: "📄 Document", sticker: "Sticker", location: "📍 Location", contacts: "👤 Contact", template: "Template" };
  const text = m.body?.replace(/\s+/g, " ").trim();
  const head = label[m.type];
  return (head ? (text ? `${head}: ${text}` : head) : text || "Message").slice(0, 120);
}

// ───────────────────────────── media ─────────────────────────────

const EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/amr": "amr",
  "video/mp4": "mp4", "video/3gpp": "3gp", "application/pdf": "pdf",
};
const MAX_MEDIA = 25 * 1024 * 1024;

/** `whatsapp_media`: copy one message's file from the provider into the business's store. */
export async function waMediaJob(job: { payload: unknown; businessId?: number | null }) {
  const { messageId, channelId } = job.payload as { messageId: number; channelId: number };
  const db = await getDb();
  const [m] = await db.select().from(s.waMessages).where(eq(s.waMessages.id, messageId));
  if (!m || !m.mediaRef || m.mediaKey) return { done: true as const, result: "nothing to do" };
  const ch = await channelById(channelId);
  if (!ch) return { done: true as const, result: "channel gone" };
  let file;
  try {
    file = await (await driverOf(ch)).fetchMedia(m.mediaRef);
  } catch (e) {
    if (e instanceof WaError && !e.retry) {
      await db.update(s.waMessages).set({ error: `File not received: ${e.message}` }).where(eq(s.waMessages.id, m.id));
      return { done: true as const, result: e.message };
    }
    throw e;
  }
  if (file.bytes.byteLength > MAX_MEDIA) {
    await db.update(s.waMessages).set({ error: "File too large to keep" }).where(eq(s.waMessages.id, m.id));
    return { done: true as const, result: "too large" };
  }
  const mime = m.mediaMime ?? file.mime;
  const ext = EXT[mime.split(";")[0]!.trim()] ?? (m.mediaName?.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "bin");
  const key = `${m.businessId}/whatsapp/${m.conversationId}/${m.id}.${ext}`;
  await uploadFile("attachments", key, file.bytes, mime);
  await db.update(s.waMessages).set({ mediaKey: key, mediaMime: mime, mediaName: m.mediaName ?? file.filename, error: null }).where(eq(s.waMessages.id, m.id));
  await notifyWhatsapp();
  return { done: true as const, result: { key, bytes: file.bytes.byteLength } };
}

/** A message's file for the inbox (permission checked by the caller). */
export async function mediaOfMessage(session: Session, messageId: number) {
  const db = await getDb();
  const [m] = await db.select().from(s.waMessages).where(and(eq(s.waMessages.id, messageId), eq(s.waMessages.businessId, session.business!.id)));
  if (!m?.mediaKey) return null;
  await visibleConversation(session, m.conversationId);
  const got = await readFile("attachments", m.mediaKey);
  return got ? { ...got, contentType: m.mediaMime ?? got.contentType, name: m.mediaName } : null;
}

// ───────────────────────────── inbox ─────────────────────────────

export const INBOX_FILTERS = ["all", "unread", "needs_reply", "mine", "unassigned", "done"] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];

/** Who may see what (docs/31 §B4): `view_all` every chat; `inbox.view` the ones assigned to them or to nobody. */
function visibleWhere(session: Session): SQL | undefined {
  if (can(session, "whatsapp.inbox.view_all")) return undefined;
  return or(isNull(s.waConversations.assignedUserId), eq(s.waConversations.assignedUserId, session.user.id));
}

export async function visibleConversation(session: Session, id: number): Promise<Conversation> {
  const db = await getDb();
  const [c] = await db.select().from(s.waConversations).where(and(eq(s.waConversations.id, id), eq(s.waConversations.businessId, session.business!.id), visibleWhere(session)));
  if (!c) throw new AppError("This chat isn't there, or isn't yours to see");
  return c;
}

export type ChatRow = Conversation & { contactName: string | null; assignedName: string | null; windowOpen: boolean };

export async function listChats(session: Session, o: { filter?: InboxFilter; q?: string; before?: string | null; limit?: number } = {}): Promise<{ rows: ChatRow[]; next: string | null }> {
  const db = await getDb();
  const c = s.waConversations;
  const limit = Math.min(o.limit ?? 50, 100);
  const conds: Array<SQL | undefined> = [eq(c.businessId, session.business!.id), visibleWhere(session)];
  const f = o.filter ?? "all";
  if (f === "done") conds.push(eq(c.status, "done")); else conds.push(eq(c.status, "open"));
  if (f === "unread") conds.push(sql`${c.unread} > 0`);
  if (f === "needs_reply") conds.push(eq(c.needsReply, true));
  if (f === "mine") conds.push(eq(c.assignedUserId, session.user.id));
  if (f === "unassigned") conds.push(isNull(c.assignedUserId));
  const q = o.q?.trim();
  if (q) {
    const digits = q.replace(/\D/g, "");
    const like = `%${q.replace(/[\\%_]/g, (x) => `\\${x}`)}%`; // `%` and `_` typed are literal
    conds.push(or(ilike(c.name, like), ilike(s.contacts.displayName, like), digits.length >= 3 ? sql`${c.waId} like ${`%${digits}%`}` : undefined));
  }
  // Pages go by (last message time, id) at full precision, chats with no message yet last: a cursor of the time
  // alone (to the millisecond) skipped chats that shared it and never reached the ones without a time.
  const at = sql`coalesce(${c.lastMessageAt}, '-infinity'::timestamptz)`;
  const cur = parseChatCursor(o.before);
  if (cur) conds.push(sql`(${at}, ${c.id}) < (${cur.at}::timestamptz, ${cur.id}::bigint)`);
  const rows = await db.select({ c, contactName: s.contacts.displayName, first: s.users.firstName, last: s.users.lastName, cursorAt: sql<string>`${at}::text` })
    .from(c).leftJoin(s.contacts, eq(s.contacts.id, c.contactId)).leftJoin(s.users, eq(s.users.id, c.assignedUserId))
    .where(and(...conds)).orderBy(sql`${at} desc`, desc(c.id)).limit(limit + 1);
  const now = Date.now();
  const out = rows.slice(0, limit).map((r) => ({
    ...r.c, contactName: r.contactName, assignedName: r.first ? `${r.first} ${r.last ?? ""}`.trim() : null,
    windowOpen: Boolean(r.c.lastInboundAt && now - r.c.lastInboundAt.getTime() < WINDOW_MS),
  }));
  const lastRow = rows[limit - 1];
  return { rows: out, next: rows.length > limit && lastRow ? `${lastRow.cursorAt}|${lastRow.c.id}` : null };
}

/** `listChats` cursor: "<timestamptz as Postgres prints it, or -infinity>|<id>". */
function parseChatCursor(v: string | null | undefined): { at: string; id: number } | null {
  const m = v?.match(/^(-infinity|\d{4}-\d\d-\d\d[ T][\d:.]+(?:[+-]\d\d(?::?\d\d)?)?)\|(\d+)$/);
  if (!m) return null;
  return { at: m[1]!, id: Number(m[2]) };
}

/** One chat's messages, newest last; `before` pages back. Opening it marks it read. */
export async function readChat(session: Session, id: number, o: { before?: number | null; limit?: number } = {}) {
  const conv = await visibleConversation(session, id);
  const db = await getDb();
  const limit = Math.min(o.limit ?? 60, 200);
  const m = s.waMessages;
  // older than the message `before` in the order shown (sent time, then id): paging by id alone skipped or repeated a
  // message that arrived late with an earlier sent time
  const older = o.before ? sql`(${m.sentAt}, ${m.id}) < (select b.sent_at, b.id from wa_messages b where b.id = ${o.before} and b.conversation_id = ${conv.id})` : undefined;
  const rows = await db.select().from(m).where(and(eq(m.conversationId, conv.id), older)).orderBy(desc(m.sentAt), desc(m.id)).limit(limit + 1);
  if (conv.unread > 0 && !o.before) {
    await db.update(s.waConversations).set({ unread: 0 }).where(eq(s.waConversations.id, conv.id));
    // blue ticks for the customer; best effort
    const lastIn = rows.find((r) => r.direction === "in" && r.wamid);
    const ch = lastIn ? await channelById(conv.channelId) : null;
    if (ch && lastIn) await (await driverOf(ch)).markRead?.(lastIn.wamid!).catch(() => {});
  }
  const messages = rows.slice(0, limit).reverse();
  // who sent each staff reply ("Meena" under the bubble)
  const ids = [...new Set(messages.map((r) => r.sentByUserId).filter((x): x is number => x != null))];
  const senders: Record<number, string> = {};
  if (ids.length) for (const u of await db.select({ id: s.users.id, first: s.users.firstName }).from(s.users).where(inArray(s.users.id, ids))) senders[u.id] = u.first;
  return { conversation: { ...conv, unread: 0 }, messages, more: rows.length > limit, senders };
}

/** True while the customer's last message is under 24 hours old (free replies, no template needed). */
export const windowOpen = (c: Pick<Conversation, "lastInboundAt">, now = Date.now()) => Boolean(c.lastInboundAt && now - c.lastInboundAt.getTime() < WINDOW_MS);

/** Send one message into a chat as a staff member; kept here with its status. */
export async function sendToChat(session: Session, conversationId: number, msg: WaOutgoingBody, o: { source?: string; documentId?: number | null; clientKey?: string } = {}): Promise<Message> {
  const conv = await visibleConversation(session, conversationId);
  if (msg.type !== "template" && !windowOpen(conv)) throw new AppError("More than 24 hours since the customer last wrote — only an approved template can be sent now");
  if (msg.type === "template" && !can(session, "whatsapp.send_template")) throw new AppError("You can't send templates (paid messages)");
  const ch = await channelById(conv.channelId);
  if (!ch || ch.status === "disconnected") throw new AppError("This WhatsApp number is no longer connected");
  const db = await getDb();
  const full = { ...msg, to: conv.waId } as WaOutgoing;
  const [row] = await db.insert(s.waMessages).values({
    businessId: conv.businessId, conversationId: conv.id, direction: "out", source: o.source ?? "staff", type: full.type, body: outgoingText(full),
    payload: { ...full } as Record<string, unknown>, status: "queued", sentByUserId: session.user.id, documentId: o.documentId ?? null,
  }).returning();
  const r = await (await driverOf(ch)).send(full, o.clientKey ?? `bo-${conv.businessId}-${row!.id}`);
  const [done] = await db.update(s.waMessages).set(r.ok
    ? { providerId: r.providerId, wamid: r.wamid, status: "sent", statusAt: new Date() }
    : { status: "failed", error: r.error, statusAt: new Date() }).where(eq(s.waMessages.id, row!.id)).returning();
  await db.update(s.waConversations).set({ lastMessageAt: new Date(), lastPreview: previewOf(done!), ...(r.ok ? { needsReply: false } : {}), updatedAt: new Date() }).where(eq(s.waConversations.id, conv.id));
  await notifyWhatsapp();
  if (!r.ok) throw new AppError(`Not sent: ${r.error}`);
  return done!;
}

export async function assignChat(session: Session, conversationId: number, userId: number | null) {
  const conv = await visibleConversation(session, conversationId);
  if (userId !== session.user.id && !can(session, "whatsapp.assign")) throw new AppError("You can only take a chat yourself");
  if (userId) {
    const db = await getDb();
    const [u] = await db.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.id, userId), eq(s.users.businessId, conv.businessId)));
    if (!u) throw new AppError("Pick someone from this business", "userId");
  }
  await (await getDb()).update(s.waConversations).set({ assignedUserId: userId, updatedAt: new Date() }).where(eq(s.waConversations.id, conv.id));
  await notifyWhatsapp();
}

export async function setChatDone(session: Session, conversationId: number, done: boolean) {
  const conv = await visibleConversation(session, conversationId);
  await (await getDb()).update(s.waConversations).set({ status: done ? "done" : "open", ...(done ? { needsReply: false, unread: 0 } : {}), updatedAt: new Date() }).where(eq(s.waConversations.id, conv.id));
  await notifyWhatsapp();
}

/** The badge in the top bar: open chats with unread messages the user may see. */
export async function unreadChats(session: Session): Promise<number> {
  const db = await getDb();
  const c = s.waConversations;
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(c).where(and(eq(c.businessId, session.business!.id), eq(c.status, "open"), sql`${c.unread} > 0`, visibleWhere(session)));
  return r?.n ?? 0;
}

/** The numbers on the filter chips. */
export async function inboxCounts(session: Session) {
  const db = await getDb();
  const c = s.waConversations;
  const [r] = await db.select({
    all: sql<number>`count(*)::int`,
    unread: sql<number>`(count(*) filter (where ${c.unread} > 0))::int`,
    needs_reply: sql<number>`(count(*) filter (where ${c.needsReply}))::int`,
    mine: sql<number>`(count(*) filter (where ${c.assignedUserId} = ${session.user.id}))::int`,
    unassigned: sql<number>`(count(*) filter (where ${c.assignedUserId} is null))::int`,
  }).from(c).where(and(eq(c.businessId, session.business!.id), eq(c.status, "open"), visibleWhere(session)));
  return { all: r?.all ?? 0, unread: r?.unread ?? 0, needs_reply: r?.needs_reply ?? 0, mine: r?.mine ?? 0, unassigned: r?.unassigned ?? 0 } as Partial<Record<InboxFilter, number>>;
}

/** What the business sees about its connection (the keys are Super admin's). */
export async function connectionOf(businessId: number) {
  const ch = await channelOfBusiness(businessId);
  return ch ? { provider: ch.provider, number: ch.displayNumber, name: ch.verifiedName, status: ch.status, lastError: ch.lastError } : null;
}

// ───────────────────────────── side panel ─────────────────────────────

export type ChatSide = {
  contact: { id: number; name: string; kind: string; mobile: string | null; group: string | null; balance: string } | null;
  bills: Array<{ id: number; no: string | null; date: Date; total: string; status: string }>;
  staff: Array<{ id: number; name: string }> | null;
  number: { display: string | null; provider: string } | null;
};

/** What the panel beside a chat shows: the customer, their balance and last bills, who may take the chat. */
export async function chatSide(session: Session, id: number): Promise<ChatSide> {
  const conv = await visibleConversation(session, id);
  const db = await getDb();
  const bid = conv.businessId;
  let contact: ChatSide["contact"] = null, bills: ChatSide["bills"] = [];
  if (conv.contactId) {
    const { balanceSql } = await import("./contact-insights");
    const side = (await kindOf(conv.contactId)) === "supplier" ? "supplier" : "customer";
    const [c] = await db.select({ id: s.contacts.id, name: s.contacts.displayName, kind: s.contacts.kind, mobile: s.contacts.mobile, group: s.customerGroups.name,
      balance: balanceSql(side).balance })
      .from(s.contacts).leftJoin(s.customerGroups, eq(s.customerGroups.id, s.contacts.customerGroupId))
      .where(and(eq(s.contacts.id, conv.contactId), eq(s.contacts.businessId, bid))).limit(1);
    if (c) {
      contact = { ...c, balance: String(c.balance ?? "0") };
      const d = s.documents;
      bills = (await db.select({ id: d.id, no: d.docNo, date: d.docDate, total: d.grandTotal, status: d.paymentStatus }).from(d)
        .where(and(eq(d.businessId, bid), eq(d.contactId, c.id), eq(d.type, c.kind === "supplier" ? "purchase" : "sale"), inArray(d.status, ["final", "received", "partially_received"])))
        .orderBy(desc(d.docDate), desc(d.id)).limit(5));
    }
  }
  const staff = can(session, "whatsapp.assign")
    ? (await db.select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName }).from(s.users)
        .where(and(eq(s.users.businessId, bid), eq(s.users.isActive, true))).orderBy(s.users.firstName).limit(200))
        .map((u) => ({ id: u.id, name: `${u.first} ${u.last ?? ""}`.trim() }))
    : null;
  const ch = await channelById(conv.channelId);
  return { contact, bills, staff, number: ch ? { display: ch.displayNumber, provider: ch.provider } : null };
}

async function kindOf(contactId: number) {
  const [c] = await (await getDb()).select({ kind: s.contacts.kind }).from(s.contacts).where(eq(s.contacts.id, contactId)).limit(1);
  return c?.kind ?? "customer";
}

/** Tie a chat to a customer or supplier (after "Add as customer", or picking one); null unties it. */
export async function linkChatContact(session: Session, id: number, contactId: number | null) {
  const conv = await visibleConversation(session, id);
  const db = await getDb();
  if (contactId) {
    const [c] = await db.select({ id: s.contacts.id }).from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, conv.businessId), isNull(s.contacts.deletedAt)));
    if (!c) throw new AppError("Pick a customer of this business", "contactId");
  }
  await db.update(s.waConversations).set({ contactId, updatedAt: new Date() }).where(eq(s.waConversations.id, conv.id));
  await notifyWhatsapp();
}

/** WhatsApp's own limits: photos 5 MB (JPEG/PNG), documents 100 MB — kept to 16 MB here. */
export const WA_SEND_IMAGE = ["image/jpeg", "image/png"];
const MAX_IMAGE = 5 * 1024 * 1024, MAX_DOC = 16 * 1024 * 1024;

/** Send a photo or PDF: kept in the business's store, the provider fetches it from a signed link. */
export async function sendFileToChat(session: Session, id: number, file: File, caption?: string | null): Promise<Message> {
  const conv = await visibleConversation(session, id);
  const image = WA_SEND_IMAGE.includes(file.type);
  if (!image && file.type !== "application/pdf") throw new AppError("Send a photo (JPEG or PNG) or a PDF", "file");
  if (file.size > (image ? MAX_IMAGE : MAX_DOC)) throw new AppError(image ? "Photos can be 5 MB at most" : "Files can be 16 MB at most", "file");
  if (!windowOpen(conv)) throw new AppError("More than 24 hours since the customer last wrote — only an approved template can be sent now");
  const safe = (file.name || (image ? "photo.jpg" : "file.pdf")).replace(/[^\w.-]+/g, "_").slice(-80);
  const key = `${conv.businessId}/whatsapp/${conv.id}/out-${Date.now()}-${safe}`;
  await uploadFile("attachments", key, await file.arrayBuffer(), file.type);
  const { signedUrl } = await import("@/lib/files/storage");
  const link = await signedUrl("attachments", key, 24 * 3600);
  const cap = caption?.trim() || undefined;
  const m = await sendToChat(session, id, image ? { type: "image", link, caption: cap } : { type: "document", link, caption: cap, filename: file.name || safe });
  const [done] = await (await getDb()).update(s.waMessages).set({ mediaKey: key, mediaMime: file.type, mediaName: file.name || safe }).where(eq(s.waMessages.id, m.id)).returning();
  return done!;
}
