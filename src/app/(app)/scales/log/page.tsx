import { can, requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { listScaleJobs } from "@/lib/services/scales";
import { EmptyState, PageHeader } from "@/components/ui";
import { ScalesTabs } from "@/components/scales/ScalesTabs";
import { JobRow } from "@/components/scales/JobRow";

export const dynamic = "force-dynamic";

/** docs/35 — every send and connection test, what the scale answered, and Try again / Cancel. */
export default async function ScaleLogPage({ searchParams }: { searchParams: Promise<{ scale?: string }> }) {
  const session = await requirePermission("scales.view");
  const scaleId = Number((await searchParams).scale) || null;
  const jobs = await listScaleJobs(await getDb(), session.business!.id, { scaleId, limit: 300 });
  const canSend = can(session, "scales.send");
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Send log" subtitle="The last 300 sends and connection tests" tabs={<ScalesTabs value="log" canManage={can(session, "scales.manage")} />} />
      {!jobs.length ? <EmptyState title="Nothing sent yet" hint="Sends and connection tests show here with what the scale answered." /> : (
        <div className="overflow-x-auto rounded-[10px] border border-line bg-white">
          <table className="dt"><thead><tr><th>When</th><th>Scale</th><th>What</th><th>Result</th><th /></tr></thead>
            <tbody>{jobs.map((j) => <JobRow key={j.id} j={j} canSend={canSend} />)}</tbody></table>
        </div>
      )}
    </div>
  );
}
