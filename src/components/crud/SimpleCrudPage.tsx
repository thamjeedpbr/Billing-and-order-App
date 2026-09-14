import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { getCrudConfig } from "@/lib/crud/registry";
import { getSimple, listSimple } from "@/lib/crud/simple";
import { saveSimpleAction } from "@/lib/crud/actions";
import { Button, Card, EmptyState, Input, LinkButton, PageHeader } from "@/components/ui";
import { SimpleForm } from "./SimpleForm";
import { DeleteButton } from "./DeleteButton";

export type SP = Promise<Record<string, string | string[] | undefined>>;

/** One page = list + (optional) create/edit panel driven by ?new=1 / ?edit=<id>. */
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
    <div className={showForm ? "grid gap-6 lg:grid-cols-[1fr_380px]" : ""}>
      <div>
        <PageHeader title={cfg.title} subtitle={`${list.total} total`} actions={canCreate && <LinkButton href={`${path}?new=1`} variant="primary">+ New {cfg.singular}</LinkButton>} />
        <form className="mb-3 flex gap-2"><Input name="q" defaultValue={q} placeholder={`Search ${cfg.title.toLowerCase()}…`} /><Button type="submit" variant="secondary">Search</Button></form>
        {list.rows.length === 0 ? (
          <EmptyState title={q ? "No matches" : `No ${cfg.title.toLowerCase()} yet`} action={canCreate && !q ? <LinkButton href={`${path}?new=1`} variant="primary">Add the first {cfg.singular}</LinkButton> : undefined} />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-stone-200 bg-white">
            <table className="w-full text-sm">
              <thead className="bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500">
                <tr>{cfg.columns.map((c) => <th key={c.key} className={`px-4 py-3 ${c.align === "right" ? "text-right" : ""}`}>{c.label}</th>)}<th className="px-4 py-3" /></tr>
              </thead>
              <tbody>
                {list.rows.map((row) => {
                  const id = Number(row.id);
                  const label = String(row[cfg.columns[0]!.key] ?? id);
                  return (
                    <tr key={id} className="border-t border-stone-100 hover:bg-stone-50">
                      {cfg.columns.map((c) => <td key={c.key} className={`px-4 py-3 ${c.align === "right" ? "text-right tabular-nums" : ""}`}>{c.render ? c.render(row) : fmt(row[c.key])}</td>)}
                      <td className="px-2 py-2 text-right whitespace-nowrap">
                        {canUpdate && <Link href={`${path}?edit=${id}`} className="min-h-11 rounded-lg px-3 py-2 text-sm font-semibold text-green-800 hover:bg-green-50">Edit</Link>}
                        {canDelete && !row.isSystem && !row.isDefault && <DeleteButton cfgKey={cfgKey} id={id} path={path} label={label} />}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {pages > 1 && (
              <div className="flex items-center justify-between border-t border-stone-100 px-4 py-2 text-sm text-stone-600">
                <span>Page {list.page} of {pages}</span>
                <div className="flex gap-2">
                  {list.page > 1 && <Link className="rounded-lg border px-3 py-1.5" href={`${path}?q=${encodeURIComponent(q)}&page=${list.page - 1}`}>Previous</Link>}
                  {list.page < pages && <Link className="rounded-lg border px-3 py-1.5" href={`${path}?q=${encodeURIComponent(q)}&page=${list.page + 1}`}>Next</Link>}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      {showForm && <Card><SimpleForm action={action} fields={fields} initial={initial} title={initial ? `Edit ${cfg.singular}` : `New ${cfg.singular}`} path={path} /></Card>}
    </div>
  );
}

function fmt(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (v instanceof Date) return v.toLocaleDateString("en-IN");
  return String(v);
}
