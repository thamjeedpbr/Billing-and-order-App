import Link from "next/link";
import { can, requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { listScaleDevices } from "@/lib/services/scales";
import { Badge, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { ScalesTabs } from "@/components/scales/ScalesTabs";
import { CONNECTIONS } from "@/lib/scales/types";
import { fmtDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

/** docs/35 — every label scale and how items reach it. */
export default async function ScaleDevicesPage() {
  const session = await requirePermission("scales.view");
  const devices = await listScaleDevices(await getDb(), session.business!.id);
  const canManage = can(session, "scales.manage");
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Scales & connections" subtitle="Each label scale, where it is and how items reach it"
        actions={canManage ? <LinkButton variant="primary" href="/scales/devices/new" hotkey="F2">Add a scale</LinkButton> : undefined}
        tabs={<ScalesTabs value="devices" canManage={canManage} />} />
      {!devices.length ? <EmptyState title="No scales yet" hint="Add each label scale in the shop." action={canManage ? <LinkButton variant="primary" href="/scales/devices/new">Add a scale</LinkButton> : undefined} /> : (
        <div className="overflow-x-auto rounded-[10px] border border-line bg-white">
          <table className="dt">
            <thead><tr><th>Scale</th><th>Location</th><th>Connection</th><th>Address</th><th>Last send</th><th /></tr></thead>
            <tbody>{devices.map((d) => (
              <tr key={d.id} className={d.isActive ? "" : "opacity-60"}>
                <td><Link href={canManage ? `/scales/devices/${d.id}` : "/scales"} className="font-semibold hover:underline">{d.name}</Link>{d.section && <div className="text-[11.5px] text-ink-soft">{d.section}</div>}{!d.isActive && <Badge>off</Badge>}</td>
                <td>{d.location}</td>
                <td>{CONNECTIONS[d.connection].label}<div className="text-[11.5px] text-ink-soft">{[d.brand, d.model].filter(Boolean).join(" ")}</div></td>
                <td className="font-mono text-[12.5px]">{d.connection === "tcp" ? `${d.ipAddress}:${d.port}` : d.connection === "folder" ? d.folderPath : "—"}</td>
                <td className="text-ink-soft">{d.lastSentAt ? fmtDateTime(d.lastSentAt) : "never"}{d.lastStatus === "failed" && <div className="text-[12px] text-red-700">failed</div>}</td>
                <td className="text-right">{canManage && <LinkButton href={`/scales/devices/${d.id}`}>Set up</LinkButton>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
