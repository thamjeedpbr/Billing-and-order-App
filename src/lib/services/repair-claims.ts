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

/** `chain(id)`: this job, the jobs it came back from and the jobs that came back from it. Follows `with recursive`. */
const chainSql = (businessId: number, jobId: number): SQL => sql`up as (
    select id, reopened_from_job_id from repair_jobs where id = ${jobId} and business_id = ${businessId}
    union select p.id, p.reopened_from_job_id from repair_jobs p join up on p.id = up.reopened_from_job_id where p.business_id = ${businessId}
  ), chain as (
    select id from up
    union select c.id from repair_jobs c join chain on c.reopened_from_job_id = chain.id where c.business_id = ${businessId} and c.deleted_at is null
  )`;

/**
 * Old parts taken back from the customer (modules/repair.md §Taking a fitted part back) are stock adjustments whose line
 * points at the sold bill line (`source_line_id`). Cancelling the adjustment in Inventory undoes it here too.
 */
const takenRows = (tx: Tx, businessId: number, lineIds: number[]) => tx.execute<{ line_id: number; quantity: string; serials: string[] | null; note: string | null; doc_no: string | null }>(sql`
  select dl.source_line_id::int as line_id, dl.quantity::text as quantity, dl.serial_numbers as serials, dl.note, d.doc_no
    from document_lines dl join documents d on d.id = dl.document_id
   where d.business_id = ${businessId} and d.type = 'stock_adjustment' and d.status <> 'cancelled' and dl.source_line_id in ${lineIds} order by d.id`);

/** Quantity taken back per bill line (a line with none is left out). */
export async function takenBackQty(tx: Tx, businessId: number, lineIds: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (lineIds.length) for (const r of await takenRows(tx, businessId, lineIds)) out.set(r.line_id, (out.get(r.line_id) ?? 0) + Number(r.quantity));
  return out;
}

/** A bill with a part taken back can't be edited or cancelled: both would put that part into stock a second time. */
export async function hasTakenBackParts(tx: Tx, businessId: number, documentId: number): Promise<boolean> {
  const rows = await tx.execute(sql`
    select 1 from document_lines sl join document_lines dl on dl.source_line_id = sl.id join documents d on d.id = dl.document_id
     where sl.document_id = ${documentId} and d.business_id = ${businessId} and d.type = 'stock_adjustment' and d.status <> 'cancelled' limit 1`);
  return rows.length > 0;
}

export type OldPart = {
  lineId: number; jobId: number; jobNo: string; variationId: number; productId: number; name: string;
  /** still with the customer */ left: number; serialised: boolean; /** their serial numbers / IMEIs */ serials: string[];
  taken: Array<{ quantity: number; serials: string[]; note: string | null; docNo: string | null }>;
};

/** Stock parts billed on the delivered jobs of an item's history: what is still fitted, and what was already taken back. */
export async function oldParts(tx: Tx, businessId: number, jobId: number): Promise<OldPart[]> {
  const rows = await tx.execute<{ line_id: number; job_id: number; job_no: string; variation_id: number; product_id: number; name: string; variant: string | null; quantity: string; returned: string; serials: string[] | null; serialised: boolean }>(sql`
    with recursive ${chainSql(businessId, jobId)}
    select dl.id::int as line_id, j.id::int as job_id, j.job_no, dl.variation_id::int as variation_id, dl.product_id::int as product_id, coalesce(dl.description, p.name) as name,
           case when dl.description is null and v.name <> 'DEFAULT' then v.name end as variant, dl.quantity::text as quantity, dl.quantity_returned::text as returned, dl.serial_numbers as serials, p.enable_serial_numbers as serialised
      from repair_jobs j join documents d on d.id = j.sale_document_id and d.status = 'final'
      join document_lines dl on dl.document_id = d.id join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id
     where j.business_id = ${businessId} and j.deleted_at is null and j.id in (select id from chain) and p.manage_stock
       and not exists (select 1 from repair_line_costs c where c.document_line_id = dl.id)
     order by j.id desc, dl.line_no`);
  if (!rows.length) return [];
  const taken = await takenRows(tx, businessId, rows.map((r) => r.line_id));
  const all = rows.flatMap((r) => r.serials ?? []);
  // a serial is still with the customer only while it is "sold" (a sales return or an undone take-back moves it on)
  const sold = new Set(all.length ? (await tx.execute<{ n: string }>(sql`select serial_number as n from product_serials where business_id = ${businessId} and status = 'sold' and serial_number in ${all}`)).map((x) => x.n) : []);
  return rows.map((r) => {
    const mine = taken.filter((t) => t.line_id === r.line_id);
    const gone = new Set(mine.flatMap((t) => t.serials ?? []));
    const serials = (r.serials ?? []).filter((n) => sold.has(n) && !gone.has(n));
    const open = Math.max(Number(r.quantity) - Number(r.returned) - mine.reduce((a, t) => a + Number(t.quantity), 0), 0);
    return { lineId: r.line_id, jobId: r.job_id, jobNo: r.job_no, variationId: r.variation_id, productId: r.product_id, name: r.variant ? `${r.name} - ${r.variant}` : r.name,
      left: r.serialised ? Math.min(open, serials.length) : open, serialised: r.serialised, serials,
      taken: mine.map((t) => ({ quantity: Number(t.quantity), serials: t.serials ?? [], note: t.note, docNo: t.doc_no })) };
  });
}

/**
 * The claims of an item's whole repair history, newest first: this job's, those of the jobs it came back from, and
 * those of the jobs that came back from it.
 */
export async function jobClaims(tx: Tx, businessId: number, tz: string | null | undefined, jobId: number): Promise<JobClaim[]> {
  const rows = await tx.execute<{ id: number | null; job_id: number; job_no: string; claimed_on: string; problem: string; work_done: string | null; new_id: number | null; new_no: string | null; new_status: RepairStatus | null; user: string | null }>(sql`
    with recursive ${chainSql(businessId, jobId)}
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
