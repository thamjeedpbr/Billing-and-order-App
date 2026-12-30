import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { window, optionRows, userName } from "@/lib/reports/sql";
import { idList, newestFirst, overLog } from "@/lib/db/log-read";

/**
 * Activity log (modules/reports.md §Activity). Every service writes a system-log line (who, entity, entity id,
 * action, a jsonb of what changed). The log is not per location, so the toolbar hides the location select. Links are
 * best effort — the entity names services use map onto the detail screens that exist.
 * The lines are read from every place they can be (lib/db/log-read.ts): the main database, lines waiting for the log
 * database, and the log database itself (docs/29 §4). Names come from the main database's users afterwards.
 */

const bidOf = (s: Session) => s.business!.id;
const MAX = 2000;
const DETAILS_MAX = 200;

/** Where an entity's detail screen lives, by the `entity` value services write. */
const ENTITY_HREF = sql`case a.entity
  when 'sale' then '/sales/' || a.entity_id
  when 'sale_return' then '/sales/' || a.entity_id
  when 'sales_order' then '/sales/orders/' || a.entity_id
  when 'purchase' then '/purchases/' || a.entity_id
  when 'contact' then '/contacts/' || a.entity_id
  when 'product' then '/products/' || a.entity_id
  when 'expense' then '/expenses/' || a.entity_id
  when 'stock_transfer' then '/inventory/transfers/' || a.entity_id
  when 'stock_adjustment' then '/inventory/adjustments/' || a.entity_id
  when 'production' then '/manufacturing/productions/' || a.entity_id
  else null end`;

function logWhere(session: Session, f: ReportFilters): SQL {
  const user = Number(f.params.user) || null, entity = f.params.entity || null;
  return sql`a.business_id = ${bidOf(session)} and ${window(f, "a.created_at")}
    ${user ? sql`and a.user_id = ${user}` : sql``} ${entity ? sql`and a.entity = ${entity}` : sql``}`;
}

async function activityLog(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const where = logWhere(session, f);
  const lines = await overLog<Row>(bidOf(session), db, (from) => sql`
    select a.id, a.created_at, a.user_id, a.entity, a.entity_id::text as entity_id, a.action,
      case when a.changes is null or a.changes = 'null'::jsonb then null
           when length(a.changes::text) > ${DETAILS_MAX} then left(a.changes::text, ${DETAILS_MAX}) || '…'
           else a.changes::text end as details,
      ${ENTITY_HREF} as _href
    from ${from}
    where ${where}
    order by a.created_at desc, a.id desc limit ${MAX + 1}`);
  const { rows, more: truncated } = newestFirst(lines.parts.map((p) => p.rows), MAX);
  const counts = await overLog<{ events: number; users: string[] | null }>(bidOf(session), db, (from) => sql`
    select count(*)::int as events, array_agg(distinct a.user_id::text) filter (where a.user_id is not null) as users from ${from} where ${where}`);
  const events = counts.parts.reduce((n, p) => n + Number(p.rows[0]?.events ?? 0), 0);
  const users = new Set(counts.parts.flatMap((p) => p.rows[0]?.users ?? []));
  // names from the main database (the log database has no users)
  const ids = [...new Set(rows.map((r) => Number(r.user_id)).filter((n) => n > 0))];
  const names = new Map(ids.length ? (await db.execute<{ id: string; name: string }>(sql`select u.id::text as id, ${userName("u")} as name from users u where u.id in (${idList(ids)})`)).map((u) => [Number(u.id), u.name]) : []);
  for (const r of rows) { r.user_name = names.get(Number(r.user_id)) ?? (r.user_id ? `User ${r.user_id}` : "System"); delete r.user_id; }
  const unreachable = lines.unreachable ? ` The log database can't be reached right now (${lines.unreachable}): only lines kept in the main database are shown.` : "";
  return {
    columns: [
      { key: "created_at", label: "When", kind: "datetime" }, { key: "user_name", label: "User" }, { key: "entity", label: "Entity" },
      { key: "entity_id", label: "ID", kind: "mono", href: "_href" }, { key: "action", label: "Action" }, { key: "details", label: "Details", kind: "mono" },
    ],
    rows, truncated, totals: null,
    kpis: [
      { label: "Events", value: String(events), kind: "int" },
      { label: "Users active", value: String(users.size), kind: "int" },
    ],
    note: (truncated
      ? `Newest ${MAX} events shown — narrow the dates, user or entity to see the rest. Details are the changed fields as recorded, cut at ${DETAILS_MAX} characters.`
      : `Who did what, newest first. Details are the changed fields as recorded (cut at ${DETAILS_MAX} characters); the ID links to the record where a screen exists.`) + unreachable,
  };
}

export const ACTIVITY_REPORTS: ReportDef[] = [
  { slug: "activity-log", title: "Activity log", group: "activity", description: "Who did what and when, with the recorded changes; filter by user or entity.", perm: "report.activity_log", defaultRange: "week", noLocation: true, everyBranch: true,
    params: async (s) => {
      const db = await getDb();
      const parts = await overLog<{ entity: string }>(bidOf(s), db, (from) => sql`select distinct a.entity from ${from} where a.business_id = ${bidOf(s)}`);
      const entities = [...new Set(parts.parts.flatMap((p) => p.rows.map((r) => r.entity)))].sort().map((entity) => ({ entity }));
      return [
        { key: "user", label: "User", options: await optionRows(s, "users"), any: "Anyone" },
        { key: "entity", label: "Entity", options: entities.map((e) => ({ value: e.entity, label: e.entity.replace(/[_-]/g, " ") })), any: "All entities" },
      ];
    }, run: activityLog },
];
