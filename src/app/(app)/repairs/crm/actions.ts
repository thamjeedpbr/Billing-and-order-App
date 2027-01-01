"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { crmCallSchema, crmCallTx, crmMessageTx, crmReviewTx } from "@/lib/services/repair-crm";

const touched = (jobId: number) => { revalidatePath("/repairs/crm"); revalidatePath(`/repairs/${jobId}`); revalidatePath("/feedback"); };

/** Repair CRM: write down a call; send the feedback or Google review link. The service checks that the job is the user's to see. */
export const crmCallAction = action({
  schema: crmCallSchema, permission: "feedback.follow_up",
  run: async (input, session) => { const r = await (await getDb()).transaction((tx) => crmCallTx(tx, session, input)); touched(input.jobId); return r; },
});
export const crmMessageAction = action({
  schema: z.object({ jobId: z.coerce.number().int().positive() }), permission: "feedback.ask",
  run: async ({ jobId }, session) => { const r = await (await getDb()).transaction((tx) => crmMessageTx(tx, session, jobId)); touched(jobId); return r; },
});
export const crmReviewAction = action({
  schema: z.object({ jobId: z.coerce.number().int().positive() }), permission: "feedback.ask",
  run: async ({ jobId }, session) => { const r = await (await getDb()).transaction((tx) => crmReviewTx(tx, session, jobId)); touched(jobId); return r; },
});
