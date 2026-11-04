import Link from "next/link";
import { AdminHeader, Box, Empty } from "@/components/admin/ui";
import { describeActivity, listActivity } from "@/lib/services/platform-overview";
import { fmtDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

/** Super admin › Activity: what super admins did — plans, payments, log in as, databases, PCs — newest first. */
export default async function ActivityPage() {
  const rows = await listActivity({ limit: 300 });
  return (
    <div className="flex flex-col gap-3.5">
      <AdminHeader title="Activity" subtitle="Everything done in Super admin, and by the platform itself: plans, payments, log in as, databases and PCs. The latest 300." />
      <Box>
        {rows.length === 0 ? <Empty>Nothing yet.</Empty> : (
          <table className="dt">
            <thead><tr><th>When</th><th>Who</th><th>What</th><th>Business</th></tr></thead>
            <tbody>{rows.map((a) => (
              <tr key={a.id}>
                <td className="whitespace-nowrap">{fmtDateTime(a.created_at)}</td>
                <td>{a.who ?? "System"}</td>
                <td>{describeActivity(a)}</td>
                <td>{a.business && a.business_id > 0 ? <Link href={`/admin/businesses/${a.business_id}?tab=activity`} className="font-semibold text-brand hover:underline">{a.business}</Link> : "Platform"}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Box>
    </div>
  );
}
