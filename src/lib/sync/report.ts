import "server-only";
import type { Sql } from "postgres";
import { readMeta } from "./meta";
import { syncStatus, type SyncStatus } from "./client";

/**
 * Settings › Sync on a PC (docs/18 §7i): what this PC still has to send, what it sent and received, what came in but is
 * held back (and what it waits for), and what was refused — read from the PC's own change log (sync_changes), its sync
 * cursors (sync_meta "sync.state"), sync_inbox and sync_conflicts. Local only: nothing here asks the website.
 */
type Cursor = { x: string; s: string };
type State = { pull?: Cursor; push?: Cursor; snap?: unknown };

/** What people call each synced table; the rest show as "Other records". */
export const SYNC_LABELS: Record<string, string> = {
  documents: "Bills and other documents", document_lines: "Bill items", payments: "Payments", contacts: "Customers and suppliers",
  products: "Products", variations: "Product prices and variants", stock_movements: "Stock movements", stock_layers: "Stock batches",
  journal_lines: "Account entries", fixed_assets: "Fixed assets", depreciation_entries: "Depreciation", users: "Users", categories: "Categories", locations: "Shops", expense_categories: "Expense categories",
  cash_sessions: "Cash drawer sessions", audit_logs: "Activity log", businesses: "Business settings", price_groups: "Price groups",
};
export const syncLabel = (t: string) => SYNC_LABELS[t] ?? t.replace(/_/g, " ");

export type Count = { tbl: string; n: number };
export type DayCount = { day: string; tbl: string; n: number };
export type UnsentDoc = { id: string; type: string; docNo: string | null; docDate: string; total: string };
export type HeldRow = { tbl: string; uid: string; receivedAt: string; waitsFor: string[]; what: string | null };
export type Refused = { id: string; tbl: string; error: string; kind: string; at: string };
export type Blocker = { pid: number; state: string | null; app: string | null; since: string; query: string | null };

export type SyncReport = {
  status: SyncStatus | null; downloaded: boolean;
  toSend: Count[]; toSendTotal: number; unsentDocs: UnsentDoc[];
  /** Changes saved here that can't be sent yet because an older database transaction on this PC is still open. */
  heldByOpenWork: number; blockers: Blocker[];
  sent: DayCount[]; received: DayCount[];
  held: HeldRow[]; heldTotal: number;
  refused: Refused[]; reviewsOpen: number;
};

const ZERO: Cursor = { x: "0", s: "0" };

export async function syncReport(sql: Sql, tz: string): Promise<SyncReport> {
  const [m] = await sql<{ v: string }[]>`select value as v from sync_meta where key = 'sync.state'`;
  const st: State = m ? (JSON.parse(m.v) as State) : {};
  const push = st.push ?? ZERO;
  const base = await syncStatus(sql);
  const [toSend, unsentDocs, held0, refused, sent, received, blockers, open, reviews] = await Promise.all([
    sql<Count[]>`select tbl, count(distinct uid)::int as n from sync_changes where origin is null and (xid, seq) > (${push.x}::xid8, ${push.s}::bigint) group by tbl order by n desc`,
    sql<UnsentDoc[]>`select d.id::text, d.type, d.doc_no as "docNo", d.doc_date::text as "docDate", d.grand_total::text as total from documents d
      where d.uid in (select uid from sync_changes where tbl = 'documents' and origin is null and (xid, seq) > (${push.x}::xid8, ${push.s}::bigint))
      order by d.doc_date desc limit 50`,
    sql<{ tbl: string; uid: string; row: Record<string, unknown> | null; received_at: string }[]>`select tbl, uid::text, row, received_at::text from sync_inbox order by received_at limit 100`,
    sql<Refused[]>`select id::text, tbl, error, kind, at::text from sync_conflicts where resolved_at is null and kind = 'rejected' order by id desc limit 50`,
    sql<DayCount[]>`select to_char(at at time zone ${tz}, 'YYYY-MM-DD') as day, tbl, count(*)::int as n from sync_changes
      where origin is null and (xid, seq) <= (${push.x}::xid8, ${push.s}::bigint) and at > now() - interval '7 days' group by 1, 2 order by 1 desc, 3 desc`,
    sql<DayCount[]>`select to_char(at at time zone ${tz}, 'YYYY-MM-DD') as day, tbl, count(*)::int as n from sync_changes
      where origin is not null and at > now() - interval '7 days' group by 1, 2 order by 1 desc, 3 desc`,
    // a transaction left open (a stuck task) holds back every change saved after it began: collect() only sends what is complete
    sql<Blocker[]>`select pid, state, application_name as app, xact_start::text as since, left(query, 160) as query from pg_stat_activity
      where datname = current_database() and pid <> pg_backend_pid() and xact_start < now() - interval '1 minute'
      order by xact_start limit 5`,
    sql<{ n: number }[]>`select count(*)::int as n from sync_changes where origin is null and (xid, seq) > (${push.x}::xid8, ${push.s}::bigint)
      and xid >= pg_snapshot_xmin(pg_current_snapshot())`,
    sql<{ n: number }[]>`select count(*)::int as n from sync_reviews where status = 'open'`.catch(() => [{ n: 0 }]),
  ]);
  const [heldCount] = await sql<{ n: number }[]>`select count(*)::int as n from sync_inbox`;
  return {
    status: base.last, downloaded: base.downloaded,
    toSend, toSendTotal: toSend.reduce((a, c) => a + c.n, 0), unsentDocs,
    heldByOpenWork: open[0]?.n ?? 0, blockers,
    sent, received,
    held: await explainHeld(sql, held0), heldTotal: heldCount?.n ?? 0,
    refused, reviewsOpen: reviews[0]?.n ?? 0,
  };
}

/** For each held row: the records it points at that this PC doesn't have yet (by table), and a name to show. */
async function explainHeld(sql: Sql, rows: { tbl: string; uid: string; row: Record<string, unknown> | null; received_at: string }[]): Promise<HeldRow[]> {
  if (!rows.length) return [];
  const meta = await readMeta(sql);
  const out: HeldRow[] = [];
  for (const h of rows) {
    const m = meta.tables.get(h.tbl);
    const waits = new Set<string>();
    if (m && h.row) {
      for (const ref of m.refs) {
        const v = h.row[ref.col];
        if (ref.local || typeof v !== "string" || !/^[0-9a-f-]{36}$/.test(v)) continue;
        const [hit] = await sql.unsafe<{ ok: number }[]>(`select 1 as ok from "${ref.table.replace(/"/g, '""')}" where uid = $1::uuid limit 1`, [v]);
        if (!hit) waits.add(syncLabel(ref.table));
      }
    }
    const r = h.row ?? {};
    const what = typeof r.doc_no === "string" ? r.doc_no : typeof r.name === "string" ? r.name : null;
    out.push({ tbl: h.tbl, uid: h.uid, receivedAt: h.received_at, waitsFor: [...waits], what });
  }
  return out;
}
