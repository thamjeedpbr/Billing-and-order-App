"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { action, AppError } from "@/lib/actions";
import { getDb } from "@/lib/db/client";
import { notifyLocation } from "@/lib/live";
import { DARKNESS } from "@/lib/print/settings";

/** Kitchen printing (kitchen-orders.md §3): test page, reprint, the counter's "not printed" alert, print agents. */

export const saveReceiptDarknessAction = action({
  schema: z.object({ darkness: z.enum(DARKNESS) }), permission: "printer.manage",
  run: async ({ darkness }, session) => {
    const { saveReceiptDarkness } = await import("./print-templates");
    await (await getDb()).transaction((tx) => saveReceiptDarkness(tx as never, session, darkness));
    revalidatePath("/settings/printers");
    return { darkness };
  },
});

export const testPrinter = action({
  schema: z.object({ printerId: z.coerce.number().int() }), permission: "printer.test_print",
  run: async ({ printerId }, session) => {
    const { queueTestPrint } = await import("./print");
    const db = await getDb();
    const id = await db.transaction((tx) => queueTestPrint(tx as never, session.business!.id, printerId));
    const [j] = await db.execute<{ location_id: number }>(sql`select location_id from print_jobs where id = ${id}`);
    await notifyLocation(j?.location_id);
    return { jobId: id };
  },
});

/** Where a test page (or any job) got to: queued / sent / printed / failed + the printer's reason. */
export const printJobStatus = action({
  schema: z.object({ jobId: z.coerce.number().int() }), permission: "printer.test_print",
  run: async ({ jobId }, session) => {
    const [j] = await (await getDb()).execute<{ status: string; last_error: string | null; attempts: number }>(sql`
      select status, last_error, attempts from print_jobs where id = ${jobId} and business_id = ${session.business!.id}`);
    if (!j) throw new AppError("Print job not found");
    return { status: j.status, error: j.last_error, attempts: Number(j.attempts) };
  },
});

export const reprintKitchenTickets = action({
  schema: z.object({ documentId: z.coerce.number().int() }), permission: "kitchen.orders.reprint",
  run: async ({ documentId }, session) => {
    const { reprintOrderKots } = await import("./print");
    const db = await getDb();
    const n = await db.transaction((tx) => reprintOrderKots(tx as never, session.business!.id, documentId));
    if (!n) throw new AppError("None of this order's kitchens has a printer");
    const [d] = await db.execute<{ location_id: number }>(sql`select location_id from documents where id = ${documentId}`);
    await notifyLocation(d?.location_id);
    return { tickets: n };
  },
});

export const kitchenPrintProblems = action({
  schema: z.object({ locationId: z.coerce.number().int() }), permission: "kitchen.orders.view",
  run: async ({ locationId }, session) => (await import("./print")).printProblems(await getDb() as never, session.business!.id, locationId),
});

export const settleKitchenPrint = action({
  schema: z.object({ jobId: z.coerce.number().int(), how: z.enum(["retry", "dismiss"]) }), permission: "printer.retry_jobs",
  run: async ({ jobId, how }, session) => {
    const db = await getDb();
    if (!(await (await import("./print")).settlePrintJob(db as never, session.business!.id, jobId, how))) throw new AppError("That ticket was printed or no longer exists");
    const [j] = await db.execute<{ location_id: number }>(sql`select location_id from print_jobs where id = ${jobId}`);
    await notifyLocation(j?.location_id);
    return { ok: true };
  },
});

export const createPrintAgentKey = action({
  schema: z.object({ name: z.string().trim().min(1, "Name the PC").max(60), locationId: z.coerce.number().int() }), permission: "printer.agents.manage",
  run: async ({ name, locationId }, session) => {
    const key = await (await getDb()).transaction(async (tx) => (await import("./print")).createPrintAgent(tx as never, session.business!.id, locationId, name));
    revalidatePath("/settings/printers");
    return { key };
  },
});

export const revokePrintAgentKey = action({
  schema: z.object({ agentId: z.coerce.number().int() }), permission: "printer.agents.manage",
  run: async ({ agentId }, session) => {
    await (await import("./print")).revokePrintAgent(await getDb() as never, session.business!.id, agentId);
    revalidatePath("/settings/printers");
    return { ok: true };
  },
});
