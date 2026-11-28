"use server";
import { z } from "zod";
import { action } from "@/lib/actions";
import { assignChat, chatSide, inboxCounts, INBOX_FILTERS, linkChatContact, listChats, readChat, sendFileToChat, sendToChat, setChatDone, unreadChats } from "./whatsapp-inbox";

/** docs/31 §B4 — the inbox's server actions (thin wrappers; the rules live in whatsapp-inbox.ts). */
const chatId = z.number().int().positive();

export const whatsappChatsPage = action({
  schema: z.object({ filter: z.enum(INBOX_FILTERS).optional(), q: z.string().max(80).optional(), before: z.string().max(40).nullish() }),
  permission: "whatsapp.inbox.view",
  run: async (i, session) => ({ ...(await listChats(session, i)), counts: await inboxCounts(session) }),
});

export const whatsappChat = action({
  schema: z.object({ id: chatId, before: z.number().int().positive().nullish() }),
  permission: "whatsapp.inbox.view",
  run: async ({ id, before }, session) => readChat(session, id, { before }),
});

export const whatsappReply = action({
  schema: z.object({ id: chatId, text: z.string().trim().min(1, "Type a message").max(4096) }),
  permission: "whatsapp.reply",
  run: async ({ id, text }, session) => {
    const m = await sendToChat(session, id, { type: "text", text, previewUrl: /https?:\/\//.test(text) });
    return { id: m.id, status: m.status };
  },
});

export const whatsappAssign = action({
  schema: z.object({ id: chatId, userId: z.number().int().positive().nullable() }),
  permission: "whatsapp.inbox.view",
  run: async ({ id, userId }, session) => { await assignChat(session, id, userId); return { ok: true }; },
});

export const whatsappDone = action({
  schema: z.object({ id: chatId, done: z.boolean() }),
  permission: "whatsapp.inbox.view",
  run: async ({ id, done }, session) => { await setChatDone(session, id, done); return { ok: true }; },
});

export const whatsappUnread = action({
  schema: z.object({}),
  permission: "whatsapp.inbox.view",
  run: async (_i, session) => ({ count: await unreadChats(session) }),
});

export const whatsappSide = action({
  schema: z.object({ id: chatId }),
  permission: "whatsapp.inbox.view",
  run: async ({ id }, session) => chatSide(session, id),
});

export const whatsappLink = action({
  schema: z.object({ id: chatId, contactId: z.number().int().positive().nullable() }),
  permission: "whatsapp.inbox.view",
  run: async ({ id, contactId }, session) => { await linkChatContact(session, id, contactId); return { ok: true }; },
});

/** Photo / PDF from the compose box (FormData: id, file, caption). */
export const whatsappSendFile = action({
  schema: z.object({ id: z.coerce.number().int().positive(), file: z.instanceof(File, { message: "Pick a file" }), caption: z.string().max(1024).nullish() }),
  permission: "whatsapp.reply",
  run: async ({ id, file, caption }, session) => {
    const m = await sendFileToChat(session, id, file, caption);
    return { id: m.id, status: m.status };
  },
});
