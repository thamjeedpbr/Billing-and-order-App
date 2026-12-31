import "server-only";
import { eq, sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Session } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { logEvent } from "@/lib/db/log";
import { MESSAGES, messagePlace, messageProblem, type MessageKey } from "@/lib/message-templates";
import type { Tx } from "./stock";

/**
 * Settings › Message templates: save one message (lib/message-templates.ts says where it is kept). The standard text is
 * not stored, so it follows a later change of ours. Reads the row locked: two people editing different messages, or
 * somebody saving Repair settings, never undo each other.
 */
export async function saveMessageTemplate(tx: Tx, session: Session, input: { key: MessageKey; text: string }) {
  const text = input.text.replace(/\r\n?/g, "\n").trim();
  const problem = messageProblem(input.key, text);
  if (problem) throw new AppError(problem, "text");
  const bid = session.business!.id;
  const [b] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid)).for("update");
  const settings = { ...((b?.settings ?? {}) as Record<string, unknown>) };
  const { path, name } = messagePlace(input.key);
  const [top, inner] = path;
  const obj = (v: unknown) => ({ ...((v && typeof v === "object" ? v : {}) as Record<string, unknown>) });
  const holder = obj(settings[top]), list = inner ? obj(holder[inner]) : holder;
  if (text === MESSAGES[input.key].text) delete list[name]; else list[name] = text;
  const value = inner ? { ...holder, [inner]: list } : list;
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), array[${top}]::text[], ${JSON.stringify(value)}::jsonb), updated_at = now() where id = ${bid}`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "message_templates", entityId: bid, action: "updated", changes: { message: input.key, text: name in list ? text : "" } });
  return { text };
}
