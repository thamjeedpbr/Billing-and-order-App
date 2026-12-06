import type { Sql, TransactionSql } from "postgres";

/**
 * Customer links start with the business's number on the WEBSITE (`5-…`, lib/db/tenant.ts publicToken): that is how a
 * link finds a business with its own database. A shop PC numbers its rows itself — its copy of the business is
 * usually 1 — so it learns the website's number from sync (the pull answer's `business`) and keeps it here.
 */
export const WEB_BUSINESS_KEY = "web_business";

/** The website's number of this PC's business, null until the first sync told it. */
export async function webBusinessOf(sql: Sql): Promise<number | null> {
  const [r] = await sql<{ v: string }[]>`select value as v from sync_meta where key = ${WEB_BUSINESS_KEY}`;
  const n = r ? Number(JSON.parse(r.v)) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Keep the website's number; when it is new here, give every customer link made on this PC so far that number
 * (made with the PC's own, or before links carried one). The edits go up with the next upload, so the website's rows
 * match the links this PC hands out. Web-store orders keep their ids (the store app holds them).
 */
export async function adoptWebBusiness(sql: Sql, business: unknown): Promise<boolean> {
  const w = Number(business);
  if (!Number.isInteger(w) || w <= 0 || (await webBusinessOf(sql)) === w) return false;
  await sql.begin(async (tx) => {
    await tx`insert into sync_meta (key, value) values (${WEB_BUSINESS_KEY}, ${JSON.stringify(w)}) on conflict (key) do update set value = excluded.value`;
    await fixLinks(tx, w);
  });
  return true;
}

const fix = (col: string, w: number) => `${col} = '${w}-' || regexp_replace(${col}, '^[0-9]+-', '')`;
const wrong = (col: string, w: number) => `${col} is not null and ${col} !~ '^${w}-'`;
export async function fixLinks(q: Sql | TransactionSql, w: number) {
  if (!Number.isInteger(w) || w <= 0) return; // only a number goes into the statements below
  await q.unsafe(`update documents set ${fix("public_id", w)} where ${wrong("public_id", w)}
    and (type = 'sale' or (type = 'purchase' and sub_type = 'used_buy')) and source is distinct from 'web'`);
  for (const [t, c] of [["contacts", "public_token"], ["repair_jobs", "public_token"], ["rental_orders", "public_token"], ["feedback", "token"], ["investors", "public_token"]] as const)
    await q.unsafe(`update ${t} set ${fix(c, w)} where ${wrong(c, w)}`);
}
