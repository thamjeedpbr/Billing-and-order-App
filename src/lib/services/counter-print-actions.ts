"use server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { action } from "@/lib/actions";
import { getDb } from "@/lib/db/client";
import { notifyLocation } from "@/lib/live";
import { pictureSchema } from "@/lib/print/picture-schema";

/** Receipts from a browser or tablet counter to its network printer (docs/33 P5, components/pos/counter-print.ts). */
const id = z.coerce.number().int().positive();

/** The shop PC prints the moment the shop's live channel says so. */
async function ping(jobId: number) {
  const [j] = await (await getDb()).execute<{ location_id: number }>(sql`select location_id from print_jobs where id = ${jobId}`);
  await notifyLocation(j?.location_id);
}

export const sendReceiptPicture = action({
  schema: z.object({ id, printerId: id, picture: pictureSchema }), permission: "sale.print",
  run: async (input, session) => {
    const { queueSaleReceiptTx } = await import("./sale-receipt");
    const r = await (await getDb()).transaction((tx) => queueSaleReceiptTx(tx, session, input));
    await ping(r.jobId);
    return r;
  },
});

export const testCounterPrinter = action({
  schema: z.object({ printerId: id, picture: pictureSchema }), permission: "sale.print",
  run: async (input, session) => {
    const { queueCounterTest } = await import("./counter-print");
    const jobId = await (await getDb()).transaction((tx) => queueCounterTest(tx as never, session, input.printerId, input.picture));
    await ping(jobId);
    return { jobId };
  },
});

export const counterJobStatus = action({
  schema: z.object({ jobId: id }), permission: "sale.print",
  run: async ({ jobId }, session) => (await import("./counter-print")).counterJob(await getDb() as never, session.business!.id, jobId),
});

export const cancelCounterPrint = action({
  schema: z.object({ jobId: id }), permission: "sale.print",
  run: async ({ jobId }, session) => (await import("./counter-print")).cancelCounterJob(await getDb() as never, session.business!.id, jobId),
});
