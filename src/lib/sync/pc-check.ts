import { z } from "zod";
import type { Sql } from "postgres";

/**
 * docs/40 phase M1 — what a syncing PC tells the website about its copy of the business, so Super admin can see whether
 * that PC could carry on alone: did it receive everything, is anything held back or refused, who can sign in there, is
 * it backed up — and, when asked, how many records it holds (compared with the website's, counted at the same moment).
 */
export const COUNTED = [
  { key: "documents", label: "Bills and other documents", money: true },
  { key: "payments", label: "Payments", money: true },
  { key: "stock_movements", label: "Stock movements", money: false },
  { key: "journal_lines", label: "Account entries", money: true },
  { key: "contacts", label: "Customers and suppliers", money: false },
  { key: "products", label: "Products", money: false },
] as const;
export type CountKey = (typeof COUNTED)[number]["key"];

const count = z.object({ n: z.number().int().min(0), total: z.string().regex(/^-?\d{1,40}(\.\d{1,20})?$/).nullable() });
const n = z.number().int().min(0);
export const pcCheckSchema = z.object({
  /** it read the website's changes to the end in this run */
  caughtUp: z.boolean(),
  /** rows received but not applied (they wait for another row) · changes refused by either side · conflicts to decide */
  held: n, refused: n, reviews: n,
  /** users (uid) whose password this PC knows: they can sign in without the website */
  signedIn: z.array(z.string().uuid()).max(1000),
  lastBackupAt: z.string().datetime().nullable(),
  /** places off the PC where a copy has arrived */
  backupPlaces: n,
  counts: z.object({ documents: count, payments: count, stock_movements: count, journal_lines: count, contacts: count, products: count }).optional(),
});
export type PcReport = z.output<typeof pcCheckSchema>;
export type Counts = NonNullable<PcReport["counts"]>;
/** As kept in devices.sync_detail: the newest report, and the last count of both sides. */
export type PcCheck = Omit<PcReport, "counts"> & { counted?: { at: string; pc: Counts; web: Counts } };

/** The super admin asked for a count after the last one was made. */
export const countsWanted = (wantedAt: Date | string | null | undefined, d: PcCheck | null | undefined): boolean =>
  !!wantedAt && (!d?.counted || new Date(d.counted.at) < new Date(wantedAt));

/** Number of records and their total, per table, for one business — the same question on the PC and on the website. */
export async function countRecords(sql: Sql, bid: number): Promise<Counts> {
  const rows = await sql<{ k: CountKey; n: number; total: string | null }[]>`
    select 'documents' as k, count(*)::int as n, trim_scale(coalesce(sum(grand_total), 0))::text as total from documents where business_id = ${bid}
    union all select 'payments', count(*)::int, trim_scale(coalesce(sum(amount), 0))::text from payments where business_id = ${bid}
    union all select 'stock_movements', count(*)::int, trim_scale(coalesce(sum(quantity), 0))::text from stock_movements where business_id = ${bid}
    union all select 'journal_lines', count(*)::int, trim_scale(coalesce(sum(l.amount), 0))::text from journal_lines l join journals j on j.id = l.journal_id where j.business_id = ${bid}
    union all select 'contacts', count(*)::int, null from contacts where business_id = ${bid}
    union all select 'products', count(*)::int, null from products where business_id = ${bid}`;
  return Object.fromEntries(rows.map((r) => [r.k, { n: r.n, total: r.total }])) as Counts;
}

/** A PC's own side of the report (its local database only). */
export async function pcDetail(sql: Sql, bid: number, caughtUp: boolean): Promise<PcReport> {
  const [r] = await sql<{ held: number; refused: number; reviews: number; signed: string[] | null; backup: Date | null; places: number }[]>`select
    (select count(*)::int from sync_inbox) as held,
    (select count(*)::int from sync_conflicts where resolved_at is null) as refused,
    (select count(*)::int from sync_reviews where status = 'open') as reviews,
    (select array_agg(uid::text) from (select uid from users where business_id = ${bid} and password_hash is not null and deleted_at is null and is_active order by id limit 1000) u) as signed,
    (select max(made_at) from pc_backup_files where business_id = ${bid}) as backup,
    (select count(*)::int from pc_backup_places where business_id = ${bid} and last_ok_at is not null) as places`;
  return { caughtUp, held: r!.held, refused: r!.refused, reviews: r!.reviews, signedIn: r!.signed ?? [], lastBackupAt: r!.backup ? new Date(r!.backup).toISOString() : null, backupPlaces: r!.places };
}
