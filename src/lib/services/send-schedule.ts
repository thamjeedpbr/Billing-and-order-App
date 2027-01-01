import "server-only";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { logEvent } from "@/lib/db/log";
import { cleanTimes, MAX_SEND_TIMES, SEND_TIME_RE, type ScheduleKey, type SendSchedule } from "@/lib/einv/send-schedule";

/** Settings › ZATCA / UAE › When bills are sent (docs/36 §7, docs/37 §12.8). */
export const sendScheduleInput = z.object({
  mode: z.enum(["instant", "scheduled"]).default("instant"),
  /** ZATCA only: B2B invoices straight away or at the same times */
  b2b: z.enum(["instant", "scheduled"]).optional(),
  times: z.array(z.string().trim().regex(SEND_TIME_RE, "A time like 23:00")).max(MAX_SEND_TIMES, `At most ${MAX_SEND_TIMES} times a day`).default([]),
}).refine((v) => (v.mode === "instant" && v.b2b !== "scheduled") || v.times.length > 0, { message: "Add at least one time", path: ["times"] });

/** Keep the schedule under `settings[key].sendSchedule` (the rest of the settings untouched); bills already queued keep their time. */
export async function saveSendSchedule(businessId: number, userId: number, key: ScheduleKey, input: SendSchedule) {
  const timed = input.mode === "scheduled" || (key === "zatca" && input.b2b === "scheduled");
  const value: SendSchedule = { mode: input.mode, times: timed ? cleanTimes(input.times) : [], ...(key === "zatca" ? { b2b: input.b2b === "scheduled" ? "scheduled" : "instant" } : {}) };
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx.update(s.businesses).set({
      settings: sql`jsonb_set(coalesce(${s.businesses.settings}, '{}'::jsonb), ${`{${key}}`}::text[],
        coalesce(${s.businesses.settings}->${key}, '{}'::jsonb) || jsonb_build_object('sendSchedule', ${JSON.stringify(value)}::jsonb))`,
      updatedAt: new Date(),
    }).where(eq(s.businesses.id, businessId));
    await logEvent(tx, { businessId, userId, entity: key === "zatca" ? "zatca" : "uae_einv", entityId: businessId, action: "send_schedule", changes: value });
  });
  return value;
}
