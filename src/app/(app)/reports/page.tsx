import { requireSession } from "@/lib/auth/session";
import { REPORTS, GROUP_ORDER } from "@/lib/reports/registry";
import { canSee } from "@/lib/reports/run";
import { GROUP_LABELS } from "@/lib/reports/types";
import { EmptyState, PageHeader } from "@/components/ui";
import { LinkHub } from "@/components/ui/LinkHub";
import { str, type SPRec } from "@/lib/list-params";

/** The reports hub: every report the user may open, grouped as in modules/reports.md. `?find=` fills the find box. */
export default async function ReportsHub({ searchParams }: { searchParams: Promise<SPRec> }) {
  const find = str(await searchParams, "find").slice(0, 60);
  const session = await requireSession();
  const visible = REPORTS.filter((r) => canSee(session, r));
  const groups = GROUP_ORDER.map((g) => ({ g, items: visible.filter((r) => r.group === g) })).filter((x) => x.items.length);
  return (
    <div>
      <PageHeader title="Reports" subtitle={`${visible.length} reports · every view is a link you can bookmark or share`} />
      {groups.length === 0 ? <EmptyState title="No reports for your role" hint="Ask an administrator for report permissions." /> : (
        <LinkHub key={find} initial={find} placeholder="Find a report — sales, stock, GST…" groups={groups.map(({ g, items }) => ({ title: GROUP_LABELS[g], items: items.map((r) => ({ href: r.href ?? `/reports/${r.slug}`, label: r.title, desc: r.description })) }))} />
      )}
    </div>
  );
}
