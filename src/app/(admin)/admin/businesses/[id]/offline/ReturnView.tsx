import Link from "next/link";
import { AdminHeader, Box } from "@/components/admin/ui";
import { CheckLists, MoveSteps, RecordsCompared } from "@/components/admin/CheckLists";
import { OfflineCheckNow } from "@/components/admin/OfflineCheckNow";
import { OfflineReturnButtons } from "@/components/admin/OfflineReturnButtons";
import type { offlineReturnOf } from "@/lib/services/offline-return";
import { pcLabel } from "@/lib/platform/offline-check";
import { countsWanted } from "@/lib/sync/pc-check";
import { fmtDateTime } from "@/lib/format";

/** Go back online (docs/40 §6): the same page, for a company that works on its shop PC. */
export function ReturnView({ id, r, back }: { id: number; r: NonNullable<Awaited<ReturnType<typeof offlineReturnOf>>>; back: React.ReactNode }) {
  const title = `Go back online: ${r.business.name}`;
  if (r.unreadable) return (
    <div><AdminHeader title={title} subtitle={back} actions={<OfflineReturnButtons businessId={id} name={r.business.name} deviceId={null} pc="The shop PC" returning ready={false} others={[]} />} />
      <Box pad><p className="pt-3 text-[13.5px] text-ink-soft">The website is closed for this business, but its database can&apos;t be read now. Try again in a moment.</p></Box></div>
  );
  const { pc, pcs, checks, ready, returning, move } = r;
  const blocks = checks.filter((c) => c.level === "block").length;
  const things = `${blocks} thing${blocks === 1 ? "" : "s"}`;
  return (
    <div className="flex max-w-[900px] flex-col gap-3.5">
      <AdminHeader title={title} subtitle={<>{back} · the shop PC sends its data, then the website opens</>}
        actions={<>
          {returning && pc?.syncDetail && <OfflineCheckNow businessId={id} deviceId={pc.id} waiting={countsWanted(pc.checkWantedAt, pc.syncDetail)} />}
          <OfflineReturnButtons businessId={id} name={r.business.name} deviceId={pc?.id ?? null} pc={pc ? pcLabel(pc) : "The shop PC"} returning={returning} ready={ready} others={pcs.filter((d) => d.id !== pc?.id).map(pcLabel)} />
        </>} />
      <MoveSteps steps={["Choose the PC", "PC sends its data", "Open the website"]} at={!returning ? 0 : ready ? 2 : 1} />
      <Box pad>
        <div className="pt-3">
          <b className="text-[14.5px]">{returning ? (ready ? "The website holds everything. You can open it." : `The PC is bringing the data back. ${things} left`) : ready ? "This business works offline. It can go back online." : `${things} to put right first`}</b>
          <p className="mt-0.5 text-[13px] text-ink-soft">{returning
            ? `Started ${move.returnAt ? `on ${fmtDateTime(move.returnAt)}` : "just now"}. The website is still closed. This page updates by itself.`
            : `Moved ${move.finishedAt ? `on ${fmtDateTime(move.finishedAt)} ` : ""}to its shop PC. Its old cloud copy is kept ${r.oldCopy === "cloud" ? "in its own database" : "in our shared database"}, and the PC only sends what changed since.`}</p>
        </div>
        {pc && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-line-soft pt-2.5 text-[13px]">
            <span className="text-ink-soft">PC with the data</span>
            {returning ? <b>{pcLabel(pc)}</b> : pcs.map((d) => d.id === pc.id ? <b key={d.id}>{pcLabel(d)}</b> : <Link key={d.id} href={`?pc=${d.id}`} className="text-accent hover:underline">{pcLabel(d)}</Link>)}
            <span className="ml-auto text-[12px] text-ink-soft">{returning ? <>last report {pc.syncReportAt ? fmtDateTime(pc.syncReportAt) : "never"}</> : <>last online {pc.lastSeenAt ? fmtDateTime(pc.lastSeenAt) : "never"}</>}</span>
          </div>
        )}
      </Box>
      <CheckLists checks={checks} titles={{ block: returning ? "Still to do" : "Put right first", warn: "Good to know", ok: "Done" }} />
      {returning && <RecordsCompared detail={pc?.syncDetail} />}
    </div>
  );
}
