import Link from "next/link";
import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { Badge, EmptyState, LinkButton, PageHeader, Pager } from "@/components/ui";
import { can } from "@/lib/auth/session";
import { recentVideos } from "@/lib/services/video";
import { ENTITY_LABEL, youtubeWatch } from "@/lib/services/video-config";
import { fmtDateTime } from "@/lib/format";

/** Video evidence (docs/30 §4): the newest videos across repairs, used devices and rentals. */
const PATH = { repair_job: "/repairs", used_device: "/used-devices", rental: "/rentals" } as const;

export default async function VideosPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("video_evidence.view");
  const page = Math.max(1, Number((await searchParams).page) || 1);
  const rows = await recentVideos(await getDb(), session, page);
  const tz = session.business!.timeZone;
  return (
    <div>
      <PageHeader title="Video evidence" subtitle="Recordings of devices at drop-off, buy, hand-over and return"
        actions={can(session, "video_evidence.settings") ? <LinkButton href="/settings/video-evidence">Settings</LinkButton> : null} />
      {!rows.length ? <EmptyState title="No videos yet" hint="Press “Record video” on a repair job, a used device or a rental." /> : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="dt">
            <thead><tr><th>When</th><th>Record</th><th>Stage</th><th>By</th><th>Where</th><th>Customer</th></tr></thead>
            <tbody>{rows.map((v) => (
              <tr key={v.id}>
                <td className="whitespace-nowrap">{fmtDateTime(v.recordedAt, tz)}</td>
                <td><span className="text-[11.5px] text-ink-soft">{ENTITY_LABEL[v.entity]}</span> <Link className="text-accent-2 hover:underline" href={`${PATH[v.entity]}/${v.entityId}`}>{v.title.split(" — ")[0]}</Link></td>
                <td>{v.stageLabel}{v.status !== "ready" && <> <Badge tone={v.status === "failed" ? "red" : "amber"}>{v.status}</Badge></>}</td>
                <td>{v.by ?? "—"}</td>
                <td>{v.youtubeId ? <a className="text-accent hover:underline" href={youtubeWatch(v.youtubeId)} target="_blank" rel="noreferrer">YouTube</a> : v.url ? <a className="text-accent hover:underline" href={v.url} target="_blank" rel="noreferrer">File</a> : "—"}</td>
                <td>{v.showCustomer ? "Shown" : ""}</td>
              </tr>))}</tbody>
          </table>
        </div>
      )}
      {(rows.length === 50 || page > 1) && <div className="mt-2"><Pager page={page} pages={rows.length === 50 ? page + 1 : page} href={(p) => `/videos${p > 1 ? `?page=${p}` : ""}`} /></div>}
    </div>
  );
}
