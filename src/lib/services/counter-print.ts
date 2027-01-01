import "server-only";
import { sql } from "drizzle-orm";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { picturePayload, type Band } from "@/lib/print/picture";
import type { CounterPrinter } from "@/lib/print/counter";
import type { Tx } from "./stock";
import { enqueueJob } from "./print";

/**
 * "Printer for this counter" in a browser or on a tablet (docs/33 P5): the network and Bluetooth receipt printers a counter may pick,
 * and the follow-up of the receipt it sent. The choice itself lives on the device (device-prefs `printer`).
 */
const mayUse = (session: Session, locationId: number | null) => locationId == null || can(session, "location.access_all") || session.locationIds.includes(locationId);

/** Receipt printers (ESC/POS: a network address, or Bluetooth on some tablet or PC) of this shop, or of every shop the user works in. */
export async function counterPrinters(db: Tx, session: Session, locationId: number | null): Promise<CounterPrinter[]> {
  const rows = await db.execute<{ id: number; name: string; paper: number; location_id: number | null; connection: string }>(sql`
    select id, name, paper_width_mm as paper, location_id, connection from printers
    where business_id = ${session.business!.id} and is_active and (connection = 'bluetooth' or (connection = 'network' and coalesce(ip_address, '') <> '')) and profile = 'escpos'
      ${locationId == null ? sql`` : sql`and (location_id is null or location_id = ${locationId})`}
    order by name, id`);
  return rows.filter((r) => mayUse(session, r.location_id == null ? null : Number(r.location_id))).map((r) => ({ id: Number(r.id), name: r.name, paperWidthMm: Number(r.paper), bluetooth: r.connection === "bluetooth" }));
}

/** A drawn test page on one of those printers. */
export async function queueCounterTest(tx: Tx, session: Session, printerId: number, picture: Band[]): Promise<number> {
  const bid = session.business!.id;
  if (!(await counterPrinters(tx, session, null)).some((p) => p.id === printerId)) throw new AppError("That printer is no longer set up — choose another", "printerId");
  const [l] = await tx.execute<{ id: number | null }>(sql`select coalesce(p.location_id, (select id from locations where business_id = ${bid} order by id limit 1)) as id from printers p where p.id = ${printerId} and p.business_id = ${bid}`);
  if (!l?.id) throw new AppError("Give the printer a location first");
  return enqueueJob(tx, { businessId: bid, locationId: Number(l.id), printerId, kind: "test", payload: picturePayload(picture), previewText: "Test page (picture)", refTable: "printers", refId: printerId });
}

export type JobState = { status: string; error: string | null };
const OURS = sql`kind in ('bill', 'test')`;
/** Where a receipt sent from the counter got to. */
export async function counterJob(tx: Tx, businessId: number, jobId: number): Promise<JobState> {
  const [j] = await tx.execute<{ status: string; last_error: string | null }>(sql`select status, last_error from print_jobs where id = ${jobId} and business_id = ${businessId} and ${OURS}`);
  if (!j) throw new AppError("Print job not found");
  return { status: j.status, error: j.last_error };
}

/**
 * Take back a receipt that has not printed, so it can't come out later as a second copy. One the shop PC is printing
 * right now can't be taken back: the status returned says so ("sent" / "printed").
 */
export async function cancelCounterJob(tx: Tx, businessId: number, jobId: number): Promise<JobState> {
  await tx.execute(sql`update print_jobs set status = 'cancelled', payload = case when payload like '@@IMG:%' then '' else payload end
    where id = ${jobId} and business_id = ${businessId} and ${OURS} and status in ('queued', 'failed')`);
  return counterJob(tx, businessId, jobId);
}
