import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requireSession } from "@/lib/auth/session";
import { REPAIR_REPORTS, canSeeRepairReports } from "@/lib/services/reports/repair";
import { LinkButton, PageHeader } from "@/components/ui";

/** Repair reports (modules/repair.md §Reports). "Own" users see figures for their own jobs only. */
export default async function RepairReportsPage() {
  const session = await requireSession();
  if (!canSeeRepairReports(session)) notFound();
  const own = !can(session, "repair.report.all");
  return (
    <div>
      <PageHeader title="Repair reports" subtitle={own ? "Figures for the jobs assigned to you" : "Jobs, profit, parts, advances and technicians"} actions={<LinkButton href="/repairs">Repair jobs</LinkButton>} />
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {REPAIR_REPORTS.map((r) => (
          <Link key={r.slug} href={`/repairs/reports/${r.slug}`} className="gbox block hover:border-accent">
            <div className="text-[15px] font-semibold text-accent">{r.title}</div>
            <p className="mt-1 text-[13px] text-ink-soft">{r.description}</p>
          </Link>
        ))}
      </div>
    </div>
  );
}
