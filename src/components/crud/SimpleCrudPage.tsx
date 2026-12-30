import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { getCrudConfig } from "@/lib/crud/registry";
import { getSimple, listSimple } from "@/lib/crud/simple";
import { saveSimpleAction } from "@/lib/crud/actions";
import { Alert, Badge, Button, EmptyState, LinkButton, PageHeader, Pager, SearchBox, SidePanel, Toolbar } from "@/components/ui";
import type { ColumnDef } from "@/lib/crud/simple";
import { SimpleForm } from "./SimpleForm";
import { DeleteButton } from "./DeleteButton";
import { fmtDate } from "@/lib/format";

export type SP = Promise<Record<string, string | string[] | undefined>>;

/** One page = grid + (optional) editor window driven by ?new=1 / ?edit=<id>. F2 new, F3 search, Esc close. */
/** `tabs` go in the page header between the title and the New button (e.g. a section switcher). */
export async function SimpleCrudPage({ cfgKey, path, searchParams, tabs }: { cfgKey: string; path: string; searchParams: SP; tabs?: React.ReactNode }) {
  const cfg = getCrudConfig(cfgKey);
  const session = await requirePermission(cfg.permissions.view);
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : "";
  const page = Number(sp.page ?? 1) || 1;
  // the form opens only for what the user may do: ?new needs create, ?edit needs update
  const editId = typeof sp.edit === "string" && can(session, cfg.permissions.update) ? Number(sp.edit) : null;
  const limit = await cfg.createLimit?.(session);
  const mayCreate = can(session, cfg.permissions.create), canCreate = mayCreate && !limit?.full;
  const isNew = sp.new === "1" && canCreate;
  const list = await listSimple(cfg, session, { search: q, page });
  const row = editId ? await getSimple(cfg, session, editId) : null;
  const initial = row && cfg.toForm ? cfg.toForm(row, session) : row;
  const showForm = isNew || (editId && initial);

  const fields = await Promise.all(cfg.fields.filter((f) => !f.when || f.when(session)).map(async ({ wordsFor, when: _when, ...f }) => ({ ...f, ...wordsFor?.(session), options: typeof f.options === "function" ? await f.options(session) : f.options })));
  const columns = cfg.columns.filter((c) => !c.when || c.when(session));
  const action = saveSimpleAction.bind(null, cfgKey, editId && initial ? editId : null, path);
  const canUpdate = can(session, cfg.permissions.update), canDelete = can(session, cfg.permissions.delete);
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));

  return (
    <div>
      <div>
        <PageHeader title={cfg.title} subtitle={limit ? `${limit.used} of ${limit.max} used` : `${list.total} records`} tabs={tabs} actions={canCreate && <LinkButton href={`${path}?new=1`} variant="primary" hotkey="F2" data-hotkey="new">New {cfg.singular}</LinkButton>} />
        {mayCreate && limit?.full && <div className="mb-2"><Alert tone="info">{limit.full}</Alert></div>}
        <Toolbar>
          <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder={`Search ${cfg.title.toLowerCase()}…`} className="w-72" /><Button type="submit" variant="secondary">Find</Button>{q && <LinkButton href={path} variant="ghost">Clear</LinkButton>}</form>
        </Toolbar>
        {list.rows.length === 0 ? (
          <EmptyState title={q ? "No matches" : `No ${cfg.title.toLowerCase()} yet`} action={canCreate && !q ? <LinkButton href={`${path}?new=1`} variant="primary">Add the first {cfg.singular}</LinkButton> : undefined} />
        ) : (
          <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
            <table className="dt">
              <thead><tr>{columns.map((c) => <th key={c.key} className={c.align === "right" ? "num" : ""}>{c.label}</th>)}<th className="w-40 text-right">Actions</th></tr></thead>
              <tbody>
                {list.rows.map((row) => {
                  const id = Number(row.id);
                  const label = String(row[columns[0]!.key] ?? id);
                  return (
                    <tr key={id} data-selected={editId === id}>
                      {columns.map((c, ci) => {
                        const main = cellOf(c, row);
                        const sub = (c.sub ?? []).map((k) => row[k]).filter((v) => v !== null && v !== undefined && v !== "" && typeof v !== "boolean").map((v) => fmt(v)).join(" · ");
                        return <td key={c.key} className={c.align === "right" ? "num tabular-nums" : ""}>
                          {ci === 0 && canUpdate ? <Link href={`${path}?edit=${id}`} className="font-medium text-brand hover:underline">{main}</Link> : ci === 0 ? <span className="font-medium">{main}</span> : main}
                          {sub && <div className="text-[11.5px] font-normal text-ink-soft">{sub}</div>}
                        </td>;
                      })}
                      <td className="whitespace-nowrap !py-0.5 text-right">
                        {cfgKey === "payment-accounts" && (
                          <Link href={`/payments/accounts/${id}`} className="mr-1.5 rounded-md px-2 py-1 text-[12px] font-semibold text-accent hover:bg-brand-soft">
                            Statement
                          </Link>
                        )}
                        {canUpdate && <Link href={`${path}?edit=${id}`} className="rounded-md px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel">Edit</Link>}
                        {canDelete && !row.isSystem && !row.isDefault && <DeleteButton cfgKey={cfgKey} id={id} path={path} label={label} />}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <Pager page={list.page} pages={pages} href={(p) => `${path}?q=${encodeURIComponent(q)}&page=${p}`} />
          </div>
        )}
      </div>
      {showForm && (
        <SidePanel title={initial ? `Edit ${cfg.singular}` : `New ${cfg.singular}`} subtitle={cfg.title} closeHref={path}>
          <SimpleForm action={action} fields={fields} initial={initial} path={path} />
        </SidePanel>
      )}
    </div>
  );
}

/** A cell's main content: custom render, a yes/no badge, or the plain value. */
function cellOf(c: ColumnDef, row: Record<string, unknown>): React.ReactNode {
  if (c.render) return c.render(row);
  if (c.badge) {
    const on = row[c.key] === true;
    const label = on ? c.badge.yes : c.badge.no;
    return label ? <Badge tone={on ? c.badge.yesTone ?? "green" : c.badge.noTone ?? "neutral"}>{label}</Badge> : <span className="text-ink-soft">—</span>;
  }
  return fmt(row[c.key]);
}

function fmt(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (v instanceof Date) return fmtDate(v);
  return String(v);
}
