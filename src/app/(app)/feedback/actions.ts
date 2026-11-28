"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action, AppError } from "@/lib/actions";
import { addFollowUpTx, followUpSchema, requestFeedbackTx, subjectOf } from "@/lib/services/feedback";
import { FEEDBACK_SOURCES } from "@/lib/db/schema/feedback";
import { feedbackSettings, SEND_DELAYS } from "@/lib/services/feedback-config";
import { logEvent } from "@/lib/db/log";
import * as s from "@/lib/db/schema";
import { eq, sql } from "drizzle-orm";
import { inMyLocations } from "@/lib/auth/locations";

/** Feedback (docs/30 §3): thin `action()` wrappers — Zod → `feedback.*` permission → service in one transaction. */
const PATHS: Record<string, (id: number) => string> = { repair: (id) => `/repairs/${id}`, rental: (id) => `/rentals/${id}`, used_device: (id) => `/used-devices/${id}`, sale: (id) => `/sales/${id}` };

/** "Ask for feedback" on a record: makes (or finds) the link; the page then opens WhatsApp or copies it. */
export const askFeedback = action({
  schema: z.object({ source: z.enum(FEEDBACK_SOURCES), sourceId: z.coerce.number().int().positive(), channel: z.enum(["link", "whatsapp"]).default("link") }),
  permission: "feedback.ask",
  run: async ({ source, sourceId, channel }, session) => {
    const db = await getDb();
    const r = await db.transaction(async (tx) => {
      // only for a record of my own shops (ids come from the client)
      const sub = await subjectOf(tx, session.business!.id, source, sourceId);
      if (!sub || !inMyLocations(session, sub.locationId)) throw new AppError("That record was not found");
      const out = await requestFeedbackTx(tx, session.business!, source, sourceId, session.user.id, channel);
      if (out.created) await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "feedback", entityId: out.id, action: "ask" });
      return out;
    });
    revalidatePath(PATHS[source]!(sourceId)); revalidatePath("/feedback");
    return { id: r.id, path: `/f/${r.token}` };
  },
});

export const addFollowUp = action({
  schema: followUpSchema, permission: "feedback.follow_up",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => addFollowUpTx(tx, session, input));
    revalidatePath("/feedback");
    return r;
  },
});

const slugRe = /^[a-z0-9_]{1,40}$/;
const sourceSchema = z.object({
  on: z.boolean(), delay: z.enum(SEND_DELAYS), title: z.string().trim().min(1, "Give it a title").max(80),
  questions: z.array(z.object({ key: z.string().regex(slugRe), label: z.string().trim().min(1, "Name the question").max(80), on: z.boolean() })).max(10),
});
export const saveFeedbackSettings = action({
  schema: z.object({
    sources: z.object({ repair: sourceSchema, rental: sourceSchema, used_device: sourceSchema, sale: sourceSchema }),
    saleOnceInDays: z.coerce.number().int().min(0).max(365), recommend: z.boolean(), comment: z.boolean(), editDays: z.coerce.number().int().min(0).max(365),
    lowRating: z.object({ on: z.boolean(), atOrBelow: z.coerce.number().int().min(1).max(4), assignTo: z.coerce.number().int().positive().nullable(), withinDays: z.coerce.number().int().min(0).max(30) }),
    googleReviewUrl: z.string().trim().max(400), googleAsk: z.boolean(),
  }),
  permission: "feedback.settings",
  run: async (input, session) => {
    if (input.googleReviewUrl && !/^https?:\/\//i.test(input.googleReviewUrl)) throw new AppError("Paste the full link, starting with https://", "googleReviewUrl");
    const bid = session.business!.id;
    const value = feedbackSettings({ feedback: input });
    const db = await getDb();
    await db.transaction(async (tx) => {
      await tx.update(s.businesses).set({ settings: sql`jsonb_set(coalesce(${s.businesses.settings}, '{}'::jsonb), '{feedback}', ${JSON.stringify(value)}::jsonb)` }).where(eq(s.businesses.id, bid));
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "business", entityId: bid, action: "feedback_settings" });
    });
    revalidatePath("/settings/feedback");
    return { ok: true };
  },
});
