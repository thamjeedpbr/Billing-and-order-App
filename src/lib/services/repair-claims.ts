import "server-only";
import { sql, type SQL } from "drizzle-orm";
import type { RepairStatus } from "@/lib/db/schema";
import type { Tx } from "./stock";

/**
 * Warranty claims on repair jobs, read side (modules/repair.md §Warranty claims). A claim is a `repair_warranty_claims`
 * row, or a job that came back under warranty without one (Came back, New job): both are the customer using the warranty.
 * Writing is in repair.ts (`claimWarranty`, `removeClaim`).
 */

/** Every claim of the business, one row each: id (null = came back without a claim row), job_id, claimed_on, … */
export const claimRowsSql = (businessId: number, tz: string | null | undefined): SQL => sql`(
  select w.id, w.job_id, w.claimed_on, w.problem, w.work_done, w.new_job_id, w.created_by, w.created_at
    from repair_warranty_claims w where w.business_id = ${businessId} and w.deleted_at is null
  union all
  select null::bigint, b.reopened_from_job_id, (b.created_at at time zone ${tz ?? "Asia/Kolkata"})::date, array_to_string(b.problems, ', '), null::text, b.id, b.created_by, b.created_at
    from repair_jobs b where b.business_id = ${businessId} and b.deleted_at is null and b.is_warranty and b.reopened_from_job_id is not null
     and not exists (select 1 from repair_warranty_claims w where w.new_job_id = b.id and w.deleted_at is null))`;

export type JobClaim = {
  /** null = the item came back as a warranty job, nothing to remove here */ id: number | null;
  /** the job whose warranty was used */ jobId: number; jobNo: string;
  claimedOn: string; problem: string; workDone: string | null;
  newJob: { id: number; jobNo: string; status: RepairStatus } | null; user: string | null;
};

/**
 * The claims of an item's whole repair history, newest first: this job's, those of the jobs it came back from, and
 * those of the jobs that came back from it.
 */
export async function jobClaims(tx: Tx, businessId: number, tz: string | null | undefined, jobId: number): Promise<JobClaim[]> {
  const rows = await tx.execute<{ id: number | null; job_id: number; job_no: string; claimed_on: string; problem: string; work_done: string | null; new_id: number | null; new_no: string | null; new_status: RepairStatus | null; user: string | null }>(sql`
    with recursive up as (
      select id, reopened_from_job_id from repair_jobs where id = ${jobId} and business_id = ${businessId}
      union select p.id, p.reopened_from_job_id from repair_jobs p join up on p.id = up.reopened_from_job_id where p.business_id = ${businessId}
    ), chain as (
      select id from up
      union select c.id from repair_jobs c join chain on c.reopened_from_job_id = chain.id where c.business_id = ${businessId} and c.deleted_at is null
    )
    select c.id::int as id, j.id::int as job_id, j.job_no, c.claimed_on::text as claimed_on, c.problem, c.work_done, n.id::int as new_id, n.job_no as new_no, n.status as new_status,
           nullif(trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), '') as "user"
      from ${claimRowsSql(businessId, tz)} c join repair_jobs j on j.id = c.job_id left join repair_jobs n on n.id = c.new_job_id and n.deleted_at is null left join users u on u.id = c.created_by
     where c.job_id in (select id from chain) order by c.claimed_on desc, c.created_at desc, c.new_job_id desc nulls last`);
  return rows.map((r) => ({ id: r.id, jobId: r.job_id, jobNo: r.job_no, claimedOn: r.claimed_on, problem: r.problem, workDone: r.work_done,
    newJob: r.new_id && r.new_no && r.new_status ? { id: r.new_id, jobNo: r.new_no, status: r.new_status } : null, user: r.user }));
}

/** How often, and when last, the warranty of each of these jobs was claimed (a job without claims is left out). */
export async function claimCounts(tx: Tx, businessId: number, tz: string | null | undefined, jobIds: number[]): Promise<Map<number, { count: number; last: string }>> {
  if (!jobIds.length) return new Map();
  const rows = await tx.execute<{ job_id: number; n: number; last: string }>(sql`
    select c.job_id::int as job_id, count(*)::int as n, max(c.claimed_on)::text as last from ${claimRowsSql(businessId, tz)} c where c.job_id in ${jobIds} group by c.job_id`);
  return new Map(rows.map((r) => [r.job_id, { count: r.n, last: r.last }]));
}
