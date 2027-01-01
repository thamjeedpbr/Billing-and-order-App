import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminHeader, Box } from "@/components/admin/ui";
import { CheckLists, MoveSteps, RecordsCompared } from "@/components/admin/CheckLists";
import { OfflineCheckNow } from "@/components/admin/OfflineCheckNow";
import { OfflinePcs } from "@/components/admin/OfflinePcs";
import { OfflineMoveButtons } from "@/components/admin/OfflineMoveButtons";
import { offlineCheckOf } from "@/lib/services/offline-check";
import { offlineReturnOf } from "@/lib/services/offline-return";
import { ReturnView } from "./ReturnView";
import { pcLabel } from "@/lib/platform/offline-check";
import { countsWanted } from "@/lib/sync/pc-check";
import { fmtDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

/** Super admin › business › Plan › Setup › Move to offline (docs/40 §2): the checks, then close the website, then finish — or, for a company that moved, Go back online (§6). */
export default async function OfflineCheckPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ pc?: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id < 1) notFound();
  const chosen = Number((await searchParams).pc) || null;
  const link = (name: string) => <Link href={`/admin/businesses/${id}?tab=plan`} className="text-accent hover:underline">{name} › Plan</Link>;
  const home = await offlineReturnOf(id, chosen);
  if (home) return <ReturnView id={id} r={home} back={link(home.business.name)} />;
  const r = await offlineCheckOf(id, chosen);
  if (!r) notFound();
  const back = link(r.business.name);
  const note = (text: string) => <div><AdminHeader title={`Move to offline: ${r.business.name}`} subtitle={back} /><Box pad><p className="pt-3 text-[13.5px] text-ink-soft">{text}</p></Box></div>;
  if (r.offline) return note("This business has worked offline from the start: its data was never on the website. Bringing it online is done by hand, from a backup of its PC.");
  if (r.unreadable && !r.move) return note("Its database can't be read now. Check its status in the Data tab, then try again.");

  if (r.unreadable) return (
    <div><AdminHeader title={`Move to offline: ${r.business.name}`} subtitle={back} actions={<OfflineMoveButtons businessId={id} name={r.business.name} deviceId={null} pc="" moving ready={false} others={[]} />} />
      <Box pad><p className="pt-3 text-[13.5px] text-ink-soft">The website is closed for this business, but its database can&apos;t be read now. Try again in a moment.</p></Box></div>
  );

  const { pc, checks, ready, syncing, move, rows, direct } = r;
  const blocks = checks.filter((c) => c.level === "block").length;
  return (
    <div className="flex max-w-[900px] flex-col gap-3.5">
      <AdminHeader title={`Move to offline: ${r.business.name}`} subtitle={<>{back} · from the website to one shop PC that works alone</>}
        actions={<>
          {pc?.syncDetail && <OfflineCheckNow businessId={id} deviceId={pc.id} waiting={countsWanted(pc.checkWantedAt, pc.syncDetail)} />}
          <OfflineMoveButtons businessId={id} name={r.business.name} deviceId={pc?.id ?? null} pc={pc ? pcLabel(pc) : "The shop PC"} moving={!!move} ready={ready} others={move ? r.others.map(pcLabel) : []} />
        </>} />
      <MoveSteps steps={["Check", "Close the website", "PC takes the rest", "Finish"]} at={!move ? (ready ? 1 : 0) : ready ? 3 : 2} />
      <Box pad>
        <div className="pt-3">
          <b className="text-[14.5px]">{move ? (ready ? "The PC has everything. You can finish." : `Website closed. ${blocks} thing${blocks === 1 ? "" : "s"} left before you can finish`) : ready ? "Nothing blocks this move" : `${blocks} thing${blocks === 1 ? "" : "s"} to put right first`}</b>
          <p className="mt-0.5 text-[13px] text-ink-soft">{move ? `Closed ${move.closedAt ? `on ${fmtDateTime(move.closedAt)}` : "just now"}. The PC keeps billing. This page updates by itself, and until you finish you can cancel.` : "Nothing has been moved, and the website is open for this business."}</p>
        </div>
        {pc && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-line-soft pt-2.5 text-[13px]">
            <span className="text-ink-soft">PC that would keep the data</span>
            {syncing.map((d) => d.id === pc.id
              ? <b key={d.id}>{pcLabel(d)}</b>
              : <Link key={d.id} href={`?pc=${d.id}`} className="text-accent hover:underline">{pcLabel(d)}</Link>)}
            <span className="ml-auto text-[12px] text-ink-soft">last report {pc.syncReportAt ? fmtDateTime(pc.syncReportAt) : "never"}</span>
          </div>
        )}
      </Box>

      {(rows.length > 1 || (direct && rows.length > 0)) && <OfflinePcs businessId={id} rows={rows} locked={!!move} />}
      <CheckLists checks={checks} titles={{ block: move ? "Still to do" : "Put right first", warn: "Tell the customer", ok: "Done" }} />
      <RecordsCompared detail={pc?.syncDetail} />
    </div>
  );
}
