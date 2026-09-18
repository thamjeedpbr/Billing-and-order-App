import Link from "next/link";
import { requireSession } from "@/lib/auth/session";
import { REPORTS, GROUP_ORDER } from "@/lib/reports/registry";
import { canSee } from "@/lib/reports/run";
import { GROUP_LABELS } from "@/lib/reports/types";
import { EmptyState, PageHeader } from "@/components/ui";

/** The reports hub: every report the user may open, grouped as in modules/reports.md. */
export default async function ReportsHub() {
  const session = await requireSession();
  const visible = REPORTS.filter((r) => canSee(session, r));
  const groups = GROUP_ORDER.map((g) => ({ g, items: visible.filter((r) => r.group === g) })).filter((x) => x.items.length);
  return (
    <div>
      <PageHeader title="Reports" subtitle={`${visible.length} reports · filters live in the URL, so any view can be shared or bookmarked`} />
      {groups.length === 0 ? <EmptyState title="No reports for your role" hint="Ask an administrator for report permissions." /> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {groups.map(({ g, items }) => (
            <section key={g} className="rounded-md border border-line bg-white shadow-[var(--shadow)]">
              <h2 className="border-b border-line-soft px-3 py-2 text-[12px] font-semibold uppercase tracking-wider text-ink-soft">{GROUP_LABELS[g]}</h2>
              <ul className="divide-y divide-line-soft">
                {items.map((r) => (
                  <li key={r.slug}>
                    <Link href={r.href ?? `/reports/${r.slug}`} className="block px-3 py-2 hover:bg-sel/40">
                      <div className="text-[13px] font-semibold text-brand">{r.title}</div>
                      <div className="text-[11.5px] text-ink-soft">{r.description}</div>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
