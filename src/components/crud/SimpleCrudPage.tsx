import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { getCrudConfig } from "@/lib/crud/registry";
import { getSimple, listSimple } from "@/lib/crud/simple";
import { saveSimpleAction } from "@/lib/crud/actions";
import { Button, EmptyState, LinkButton, PageHeader, Pager, SearchBox, Toolbar, Window } from "@/components/ui";
import { SimpleForm } from "./SimpleForm";
import { DeleteButton } from "./DeleteButton";
import { fmtDate } from "@/lib/format";

export type SP = Promise<Record<string, string | string[] | undefined>>;

/** One page = grid + (optional) editor window driven by ?new=1 / ?edit=<id>. F2 new, F3 search, Esc close. */
export async function SimpleCrudPage({ cfgKey, path, searchParams }: { cfgKey: string; path: string; searchParams: SP }) {
  const cfg = getCrudConfig(cfgKey);
  const session = await requirePermission(cfg.permissions.view);
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : "";
  const page = Number(sp.page ?? 1) || 1;
  const editId = typeof sp.edit === "string" ? Number(sp.edit) : null;
  const isNew = sp.new === "1";
  const list = await listSimple(cfg, session, { search: q, page });
  const initial = editId ? await getSimple(cfg, session, editId) : null;
  const showForm = isNew || (editId && initial);

  const fields = await Promise.all(cfg.fields.map(async (f) => ({ ...f, options: typeof f.options === "function" ? await f.options(session) : f.options })));
  const action = saveSimpleAction.bind(null, cfgKey, editId && initial ? editId : null, path);
  const canCreate = can(session, cfg.permissions.create), canUpdate = can(session, cfg.permissions.update), canDelete = can(session, cfg.permissions.delete);
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));

  return (
    <div className={showForm ? "grid gap-4 lg:grid-cols-[1fr_400px]" : ""}>
      <div>
        <PageHeader title={cfg.title} subtitle={`${list.total} records`} actions={canCreate && <LinkButton href={`${path}?new=1`} variant="primary" hotkey="F2" data-hotkey="new">New {cfg.singular}</LinkButton>} />
        <Toolbar>
          <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder={`Search ${cfg.title.toLowerCase()}…`} className="w-72" /><Button type="submit" variant="secondary">Find</Button>{q && <LinkButton href={path} variant="ghost">Clear</LinkButton>}</form>
        </Toolbar>
        {list.rows.length === 0 ? (
          <EmptyState title={q ? "No matches" : `No ${cfg.title.toLowerCase()} yet`} action={canCreate && !q ? <LinkButton href={`${path}?new=1`} variant="primary">Add the first {cfg.singular}</LinkButton> : undefined} />
        ) : (
          <div className="overflow-auto rounded-md border border-line bg-white">
            <table className="dt">
              <thead><tr><th className="w-10 num">#</th>{cfg.columns.map((c) => <th key={c.key} className={c.align === "right" ? "num" : ""}>{c.label}</th>)}<th className="w-28" /></tr></thead>
              <tbody>
                {list.rows.map((row, i) => {
                  const id = Number(row.id);
                  const label = String(row[cfg.columns[0]!.key] ?? id);
                  return (
                    <tr key={id} data-selected={editId === id}>
                      <td className="num text-ink-soft">{(list.page - 1) * list.pageSize + i + 1}</td>
                      {cfg.columns.map((c, ci) => <td key={c.key} className={c.align === "right" ? "num" : ""}>{ci === 0 && canUpdate ? <Link href={`${path}?edit=${id}`} className="font-medium text-brand hover:underline">{c.render ? c.render(row) : fmt(row[c.key])}</Link> : c.render ? c.render(row) : fmt(row[c.key])}</td>)}
                      <td className="whitespace-nowrap !py-0.5 text-right">
                        {cfgKey === "payment-accounts" && (
                          <Link href={`/payments/accounts/${id}`} className="mr-1.5 rounded-md px-2 py-1 text-[12px] font-semibold text-emerald-700 hover:bg-emerald-50">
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
      {showForm && <Window title={initial ? `Edit ${cfg.singular}` : `New ${cfg.singular}`} onCloseHref={path} className="self-start lg:sticky lg:top-0"><SimpleForm action={action} fields={fields} initial={initial} path={path} /></Window>}
    </div>
  );
}

function fmt(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (v instanceof Date) return fmtDate(v);
  return String(v);
}
