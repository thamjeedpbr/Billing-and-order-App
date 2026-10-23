import "server-only";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { ackJob, claimNetworkJobs, type ClaimedJob } from "@/lib/services/print";
import { toPrinterBytes } from "./escpos";
import { sendToPrinter } from "./send";

/** Print one claimed job and record the outcome. */
export async function printClaimed(db: Db, businessId: number, j: ClaimedJob): Promise<boolean> {
  try {
    await sendToPrinter(j.printer.ip!, j.printer.port || 9100, toPrinterBytes(j.payload, j.printer));
    await ackJob(db as never, { businessId }, j.id, true);
    return true;
  } catch (e) {
    await ackJob(db as never, { businessId }, j.id, false, e instanceof Error ? e.message : String(e));
    return false;
  }
}

/**
 * The desktop app's own print runner (kitchen-orders.md §3, "self-hosted"): every queued job of a network printer in
 * this PC's database goes straight to the printer — no agent, no internet. Called by the desktop shell every 2 s.
 */
export async function printQueued(db: Db): Promise<{ printed: number; failed: number }> {
  const out = { printed: 0, failed: 0 };
  const biz = await db.execute<{ business_id: number }>(sql`select distinct business_id from printers where connection = 'network' and is_active`);
  for (const b of biz) {
    const businessId = Number(b.business_id);
    const jobs = await claimNetworkJobs(db as never, { agentId: 0, businessId, locationId: null });
    // one printer at a time in order, printers in parallel: a dead printer doesn't hold up the others
    const byPrinter = new Map<number, ClaimedJob[]>();
    for (const j of jobs) byPrinter.set(j.printer.id, [...(byPrinter.get(j.printer.id) ?? []), j]);
    await Promise.all([...byPrinter.values()].map(async (list) => {
      for (const j of list) {
        if (await printClaimed(db, businessId, j)) out.printed++;
        else out.failed++;
      }
    }));
  }
  return out;
}
