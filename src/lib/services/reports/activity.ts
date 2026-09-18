import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { window, optionRows, userName } from "@/lib/reports/sql";

/**
 * Activity log (modules/reports.md §Activity). Every service writes an `audit_logs` row (who, entity, entity id,
 * action, a jsonb of what changed). The log is not per location, so the toolbar hides the location select. Links are
 * best effort — the entity names services use map onto the detail screens that exist.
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
  const rows = await db.execute<Row>(sql`
    select a.id, a.created_at, coalesce(${userName("u")}, 'System') as user_name, a.entity, a.entity_id::text as entity_id, a.action,
      case when a.changes is null or a.changes = 'null'::jsonb then null
           when length(a.changes::text) > ${DETAILS_MAX} then left(a.changes::text, ${DETAILS_MAX}) || '…'
           else a.changes::text end as details,
      ${ENTITY_HREF} as _href
    from audit_logs a
    left join users u on u.id = a.user_id
    where ${logWhere(session, f)}
    order by a.created_at desc, a.id desc limit ${MAX + 1}`);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
  const [k] = await db.execute<{ events: number; users: number }>(sql`
    select count(*)::int as events, count(distinct a.user_id)::int as users from audit_logs a where ${logWhere(session, f)}`);
  return {
    columns: [
      { key: "created_at", label: "When", kind: "datetime" }, { key: "user_name", label: "User" }, { key: "entity", label: "Entity" },
      { key: "entity_id", label: "ID", kind: "mono", href: "_href" }, { key: "action", label: "Action" }, { key: "details", label: "Details", kind: "mono" },
    ],
    rows, truncated, totals: null,
    kpis: [
      { label: "Events", value: String(k?.events ?? 0), kind: "int" },
      { label: "Users active", value: String(k?.users ?? 0), kind: "int" },
    ],
    note: truncated
      ? `Newest ${MAX} events shown — narrow the dates, user or entity to see the rest. Details are the changed fields as recorded, cut at ${DETAILS_MAX} characters.`
      : `Who did what, newest first. Details are the changed fields as recorded (cut at ${DETAILS_MAX} characters); the ID links to the record where a screen exists.`,
  };
}

export const ACTIVITY_REPORTS: ReportDef[] = [
  { slug: "activity-log", title: "Activity log", group: "activity", description: "Who did what and when, with the recorded changes; filter by user or entity.", perm: "report.activity_log", defaultRange: "week", noLocation: true,
    params: async (s) => {
      const db = await getDb();
      const entities = await db.execute<{ entity: string }>(sql`select distinct entity from audit_logs where business_id = ${bidOf(s)} order by 1`);
      return [
        { key: "user", label: "User", options: await optionRows(s, "users"), any: "Anyone" },
        { key: "entity", label: "Entity", options: entities.map((e) => ({ value: e.entity, label: e.entity.replace(/[_-]/g, " ") })), any: "All entities" },
      ];
    }, run: activityLog },
];
