import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";

/**
 * docs/03 §8 + docs/06 §9 — race-safe document numbers.
 * Call INSIDE the document's DB transaction. Locks the sequence row, handles period reset, returns the formatted number.
 * Pattern tokens: {prefix} {yyyy} {yy} {mm} {dd} {fy} {seq}
 */
export async function nextNumber(tx: Db, opts: { businessId: number; locationId?: number | null; docType: string; now?: Date; fyStartMonth?: number }): Promise<string> {
  const now = opts.now ?? new Date();
  const rows = await tx.execute<{ id: number; prefix: string; pattern: string; seq_padding: number; next_number: number; reset_period: string; last_reset_key: string | null }>(sql`
    select id, prefix, pattern, seq_padding, next_number, reset_period, last_reset_key
    from number_sequences
    where business_id = ${opts.businessId} and doc_type = ${opts.docType}
      and (location_id = ${opts.locationId ?? null} or location_id is null)
    order by location_id nulls last, is_default desc
    limit 1 for update`);
  const seq = rows[0];
  if (!seq) throw new Error(`No number sequence for ${opts.docType}`);

  const yyyy = String(now.getFullYear()); const yy = yyyy.slice(2);
  const mm = String(now.getMonth() + 1).padStart(2, "0"); const dd = String(now.getDate()).padStart(2, "0");
  const fyStart = opts.fyStartMonth ?? 4;
  const fyYear = now.getMonth() + 1 >= fyStart ? now.getFullYear() : now.getFullYear() - 1;
  const fy = `${fyYear}-${String(fyYear + 1).slice(2)}`;
  const resetKey = { never: "", yearly: yyyy, fy, monthly: `${yyyy}${mm}`, daily: `${yyyy}${mm}${dd}` }[seq.reset_period] ?? "";

  let n = seq.next_number;
  if (seq.reset_period !== "never" && seq.last_reset_key !== resetKey) n = 1;
  await tx.execute(sql`update number_sequences set next_number = ${n + 1}, last_reset_key = ${resetKey} where id = ${seq.id}`);

  return seq.pattern
    .replace("{prefix}", seq.prefix).replace("{yyyy}", yyyy).replace("{yy}", yy).replace("{mm}", mm).replace("{dd}", dd)
    .replace("{fy}", fy).replace("{seq}", String(n).padStart(seq.seq_padding, "0"));
}
