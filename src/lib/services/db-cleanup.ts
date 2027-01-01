import "server-only";
import { sql, type SQL } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { logEvent } from "@/lib/db/log";
import { getControlDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { withMainOf } from "./log-databases";
import { csvCell, keep, oldMainLogLines, trimMainLog } from "./db-size";
import { getDb } from "@/lib/db/client";
import { deleteFile } from "@/lib/files/storage";

/**
 * Clean up (docs/29 §5a): housekeeping rows a business's main database can do without — never the books (sales,
 * purchases, payments, journals, stock), never a bill with a number, never repair / rental / serial history. Each kind
 * has a preview (rows, and space estimated from the table's average row size) before anything is removed. Sign-in
 * codes, store sessions and AI call history are already pruned every day (ai_prune, store_prune), so they aren't here.
 * The kinds with `nightly` are also removed every night in every database (`db_housekeep`, nightlyCleanup below):
 * nothing the shop uses goes with them.
 */
export type CleanupKey = "old_log" | "jobs" | "print_jobs" | "scale_jobs" | "kitchen" | "store_api_errors" | "drafts" | "auth_audit" | "wa_messages";
type Kind = {
  key: CleanupKey; label: string; rule: string; lose: string; table: string;
  /** the rows to remove, as `select id from <table> where …` for this business */
  ids: (bid: number, own: boolean) => SQL;
  /** removed every night, for the whole database: the same rule as `ids`, every business at once */
  nightly?: SQL;
};

export const CLEANUPS: Kind[] = [
  {
    key: "jobs", label: "Finished background jobs", rule: "done, failed or cancelled, more than 30 days ago", lose: "Nothing the shop sees", table: "jobs",
    ids: (bid, own) => sql`select id from jobs where ${own ? sql`(business_id = ${bid} or business_id is null)` : sql`business_id = ${bid}`}
      and status in ('done', 'failed', 'cancelled') and coalesce(finished_at, created_at) < now() - interval '30 days'`,
    nightly: sql`select id from jobs where status in ('done', 'failed', 'cancelled') and coalesce(finished_at, created_at) < now() - interval '30 days'`,
  },
  {
    key: "print_jobs", label: "Print jobs", rule: "printed, failed or cancelled, more than 30 days ago", lose: "Reprinting from the print queue for those days", table: "print_jobs",
    ids: (bid) => sql`select id from print_jobs where business_id = ${bid} and status in ('printed', 'failed', 'cancelled') and created_at < now() - interval '30 days'`,
    nightly: sql`select id from print_jobs where status in ('printed', 'failed', 'cancelled') and created_at < now() - interval '30 days'`,
  },
  {
    // docs/35: the scales' send log (a send carries its whole item list, so these grow faster than print jobs)
    key: "scale_jobs", label: "Scale sends", rule: "done, failed or cancelled, more than 30 days ago", lose: "The Weighing scales send log for those days", table: "scale_jobs",
    ids: (bid) => sql`select id from scale_jobs where business_id = ${bid} and status in ('done', 'failed', 'cancelled') and created_at < now() - interval '30 days'`,
    nightly: sql`select id from scale_jobs where status in ('done', 'failed', 'cancelled') and created_at < now() - interval '30 days'`,
  },
  {
    key: "kitchen", label: "Kitchen tickets", rule: "served or voided, more than 90 days ago", lose: "Kitchen timing reports for those days — the bills are kept", table: "kitchen_tickets",
    ids: (bid) => sql`select id from kitchen_tickets where business_id = ${bid} and status in ('served', 'voided') and created_at < now() - interval '90 days'`,
  },
  {
    key: "store_api_errors", label: "Online store API errors", rule: "more than 30 days ago", lose: "The old error history", table: "store_api_errors",
    ids: (bid) => sql`select id from store_api_errors where business_id = ${bid} and created_at < now() - interval '30 days'`,
    nightly: sql`select id from store_api_errors where created_at < now() - interval '30 days'`,
  },
  {
    key: "drafts", label: "Unfinished carts and drafts", rule: "sales never billed (no number, nothing paid), untouched for 90 days", lose: "Those unfinished carts", table: "documents",
    ids: (bid) => sql`select id from documents where business_id = ${bid} and type = 'sale' and status = 'draft' and doc_no is null
      and coalesce(sub_type, '') not in ('repair', 'rental') and paid_total = 0 and coalesce(updated_at, created_at) < now() - interval '90 days'`,
  },
  {
    key: "auth_audit", label: "Old sign-in records", rule: "more than a year ago", lose: "Sign-in history from back then", table: "auth_audit",
    ids: (bid, own) => sql`select id from auth_audit where ${own ? sql`true` : sql`user_id in (select id from users where business_id = ${bid})`} and at < now() - interval '1 year'`,
  },
  {
    // docs/31: the chats themselves stay (customer, unread, last message); old messages go, their photos and files from
    // the file store with them, after a CSV of the messages is saved to the business's exports
    key: "wa_messages", label: "Old WhatsApp messages", rule: "more than 12 months ago", lose: "Those messages and their photos and files — the messages are saved to a file first", table: "wa_messages",
    ids: (bid) => sql`select id from wa_messages where business_id = ${bid} and sent_at < now() - interval '12 months'`,
  },
];

export type CleanupPreview = { key: CleanupKey; label: string; rule: string; lose: string; rows: number; bytes: number };

const avgRow = async (db: Db, table: string) => {
  const [r] = await db.execute<{ bytes: string; rows: string }>(sql`select pg_total_relation_size(${table}::regclass)::text as bytes, greatest(reltuples, 0)::bigint::text as rows from pg_class where oid = ${table}::regclass`);
  const rows = Number(r?.rows ?? 0);
  return rows > 0 ? Number(r?.bytes ?? 0) / rows : 0;
};

/** The log is still in the main database (no log database, or a stopped one): "Old log lines" can be offered. */
async function logInMain(bid: number) {
  const [l] = await (await getControlDb()).select({ status: s.logDatabases.status }).from(s.logDatabases).where(eq(s.logDatabases.businessId, bid));
  return !l || l.status === "stopped";
}

/** How much each kind would remove now, for a business (its own database or its share of the control database). */
export async function previewCleanup(bid: number): Promise<CleanupPreview[]> {
  const old = (await logInMain(bid)) ? await oldMainLogLines(bid) : null;
  return withMainOf(bid, async (db, isControl) => {
    const out: CleanupPreview[] = [];
    if (old) out.push({ key: "old_log", label: "Old log lines", rule: `older than ${old.keepDays} days`, lose: "Activity history from before then — exported to a file first", rows: old.rows, bytes: old.bytes });
    for (const k of CLEANUPS) {
      const [c] = await db.execute<{ n: string }>(sql`select count(*)::text as n from (${k.ids(bid, !isControl)}) x`);
      const rows = Number(c?.n ?? 0);
      out.push({ key: k.key, label: k.label, rule: k.rule, lose: k.lose, rows, bytes: Math.round(rows * (rows ? await avgRow(db, k.table) : 0)) });
    }
    return out;
  });
}

const inIds = (ids: number[]) => sql.join(ids.map((i) => sql`${i}`), sql`, `);

/**
 * Remove the chosen kinds, in chunks of 2,000. A draft that something else still points at is left alone. One line per
 * kind in the business's system log. Returns how many rows went, by kind.
 */
export async function runCleanup(bid: number, keys: CleanupKey[], userId: number | null): Promise<Partial<Record<CleanupKey, number>>> {
  const done: Partial<Record<CleanupKey, number>> = {};
  if (keys.includes("old_log") && (await logInMain(bid))) {
    let lines = 0;
    for (let i = 0; i < 10; i++) {
      const r = await trimMainLog(bid, { all: true, maxLines: 50_000 });
      if (r.error) throw new Error(r.error);
      lines += r.lines;
      if (r.lines < 50_000) break;
    }
    done.old_log = lines;
  }
  return withMainOf(bid, async (db, isControl) => {
    for (const k of CLEANUPS.filter((c) => keys.includes(c.key))) {
      let total = 0;
      for (let round = 0; round < 500; round++) {
        const ids = (await db.execute<{ id: string }>(sql`${k.ids(bid, !isControl)} order by id limit 2000`)).map((r) => Number(r.id));
        if (!ids.length) break;
        let removed = 0;
        const files: string[] = [];
        await db.transaction(async (tx) => {
          if (k.key === "kitchen") {
            await tx.execute(sql`delete from kitchen_events where ticket_id in (${inIds(ids)})`);
            removed = Number((await tx.execute(sql`delete from kitchen_tickets where id in (${inIds(ids)})`) as { count?: number }).count ?? 0); // lines go with them
          } else if (k.key === "drafts") {
            // one by one in a savepoint: a draft still referenced elsewhere (a kitchen ticket, a note) stays
            for (const id of ids) {
              try { await tx.transaction(async (sp) => { await sp.execute(sql`delete from documents where id = ${id} and business_id = ${bid}`); }); removed++; } catch { /* kept */ }
            }
          } else if (k.key === "wa_messages") {
            const w = await removeWaMessages(tx as unknown as Db, bid, ids);
            removed = w.removed; files.push(...w.files);
          } else {
            removed = Number((await tx.execute(sql`delete from ${sql.identifier(k.table)} where id in (${inIds(ids)})`) as { count?: number }).count ?? 0);
          }
        });
        // a chat's photos and files, once their messages are really gone (only keys under its own folder)
        for (const f of files) await deleteFile("attachments", f).catch(() => {});
        total += removed;
        if (removed === 0 || ids.length < 2000) break; // only kept drafts left: stop
      }
      done[k.key] = total;
      if (total) await logEvent(db, { businessId: bid, userId, entity: "cleanup", entityId: bid, action: k.key, changes: { rows: total } }, { to: "both" });
    }
    return done;
  });
}

const WA_COLS = ["id", "conversation_id", "wa_id", "name", "direction", "source", "type", "body", "status", "media_name", "media_mime", "document_id", "sent_at"];

/**
 * Old WhatsApp messages: a gzipped CSV of them in the business's exports first (nothing is removed if that fails), then
 * the rows. Returns the copied photos / files to remove from the store after the commit.
 */
async function removeWaMessages(tx: Db, bid: number, ids: number[]): Promise<{ removed: number; files: string[] }> {
  const rows = [...await tx.execute<Record<string, unknown> & { media_key: string | null }>(sql`
    select m.id, m.conversation_id, c.wa_id, c.name, m.direction, m.source, m.type, m.body, m.status, m.media_name, m.media_mime,
      m.document_id, m.sent_at, m.media_key
    from wa_messages m join wa_conversations c on c.id = m.conversation_id where m.business_id = ${bid} and m.id in (${inIds(ids)}) order by m.sent_at, m.id`)];
  if (!rows.length) return { removed: 0, files: [] };
  const text = [WA_COLS.join(","), ...rows.map((r) => WA_COLS.map((c) => csvCell(r[c])).join(","))].join("\n") + "\n";
  await keep(`cleanup/${bid}/whatsapp-${new Date().toISOString().slice(0, 10)}-${Date.now()}.csv.gz`,
    new Blob([text]).stream().pipeThrough(new CompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>));
  const r = await tx.execute(sql`delete from wa_messages where business_id = ${bid} and id in (${inIds(ids)})`) as { count?: number };
  const files = rows.map((m) => m.media_key).filter((k): k is string => !!k && k.startsWith(`${bid}/whatsapp/`));
  return { removed: Number(r.count ?? rows.length), files };
}

/**
 * The nightly part of Clean up, in the current database (control or a business's own): the `nightly` kinds, for
 * every business in it at once, in chunks. Rows removed, by kind.
 */
export async function nightlyCleanup(): Promise<Partial<Record<CleanupKey, number>>> {
  const db = await getDb();
  const done: Partial<Record<CleanupKey, number>> = {};
  for (const k of CLEANUPS) {
    if (!k.nightly) continue;
    let total = 0;
    for (let round = 0; round < 500; round++) {
      const r = await db.execute(sql`delete from ${sql.identifier(k.table)} where id in (${k.nightly} limit 5000)`) as { count?: number };
      const n = Number(r.count ?? 0);
      total += n;
      if (n < 5000) break;
    }
    if (total) done[k.key] = total;
  }
  return done;
}
