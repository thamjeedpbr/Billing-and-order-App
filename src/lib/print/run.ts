import "server-only";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { ackJob, claimNetworkJobs, type ClaimedJob } from "@/lib/services/print";
import { jobBytes } from "./bytes";
import { printerReachable, sendToPrinter } from "./send";
import { isDirectDesktop } from "@/lib/db/client";

/**
 * Setup D (docs/24): every PC of the business runs this on the one shared database, in every shop. A PC must not take
 * another shop's ticket — it can't reach that printer, and the ticket would use up its attempts there. So a PC claims
 * only the jobs of printers it reaches right now (asked at most every 20 s per printer); the rest wait for a PC that
 * does. A PC with its own database (one shop) claims everything, as before.
 */
const reach = new Map<string, { ok: boolean; at: number }>();
async function reachablePrinters(db: Db, businessId: number): Promise<number[]> {
  const printers = await db.execute<{ id: number; ip: string; port: number | null }>(sql`
    select id, ip_address as ip, port from printers where business_id = ${businessId} and connection = 'network' and is_active and coalesce(ip_address, '') <> ''`);
  const now = Date.now();
  const ok = await Promise.all(printers.map(async (p) => {
    const key = `${p.ip}:${p.port || 9100}`;
    const known = reach.get(key);
    if (known && now - known.at < 20_000) return known.ok;
    const answer = await printerReachable(p.ip, Number(p.port) || 9100);
    reach.set(key, { ok: answer, at: now });
    return answer;
  }));
  return printers.filter((_, i) => ok[i]).map((p) => Number(p.id));
}

/** Print one claimed job and record the outcome. */
export async function printClaimed(db: Db, businessId: number, j: ClaimedJob): Promise<boolean> {
  try {
    await sendToPrinter(j.printer.ip!, j.printer.port || 9100, jobBytes(j));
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
    const printerIds = isDirectDesktop() ? await reachablePrinters(db, businessId) : undefined;
    const jobs = await claimNetworkJobs(db as never, { agentId: 0, businessId, locationId: null, printerIds });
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
