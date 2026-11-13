import "server-only";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import type { Tx } from "./stock";
import { advancesFor } from "./shop-common";

/**
 * Money on one repair job that is not on its bill (modules/repair.md §Money). Kept apart from repair.ts so whatsapp.ts
 * can read it too (repair.ts imports whatsapp.ts).
 *
 * A refund given from the job (repair.ts refundJob) is a normal refund payment tagged `ref_type = 'repair_job'`. The part
 * of it not set against a credit note came out of the job's advance, so the advance still held is the unused advance
 * less that — the same sum the customer's wallet uses (customer-balance.ts walletBalance), for this job only.
 */
export const JOB_REFUNDS_SQL = (jobId: unknown, businessId: unknown) => sql`
  (select p.amount, p.amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0) as from_advance
     from payments p
    where p.business_id = ${businessId} and p.ref_type = 'repair_job' and p.ref_id = ${jobId} and p.is_refund and p.direction = 'out' and p.deleted_at is null)`;

export async function jobAdvance(tx: Tx, businessId: number, jobId: number) {
  const a = await advancesFor(tx, businessId, "repair_job", jobId);
  const [r] = await tx.execute<{ refunded: string; from_advance: string }>(sql`
    select coalesce(sum(x.amount), 0)::text as refunded, coalesce(sum(x.from_advance), 0)::text as from_advance from ${JOB_REFUNDS_SQL(jobId, businessId)} x`);
  return {
    taken: a.taken,
    /** still held for the job: unused advance less what was handed back from it */
    // advancesFor already takes off every refund tagged to the job; add those back and take off only the part paid from the advance
    left: Decimal.max(new Decimal(a.left).plus((a as { refunded?: string }).refunded ?? 0).minus(r?.from_advance ?? 0), 0).toFixed(4),
    /** every refund given from this job (advance refunds and refunds after delivery) */
    refunded: new Decimal(r?.refunded ?? 0).toFixed(4),
  };
}
