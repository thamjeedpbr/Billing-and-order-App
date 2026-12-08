import Link from "next/link";
import { Badge, Card } from "@/components/ui";
import type { SyncStatus } from "@/lib/sync/client";
import { displayTimeZone } from "@/lib/format";

/** Settings › Business on a PC with cloud sync (docs/18 §B3b): the last run, and rows that could not be applied. */
export type SyncConflict = { id: string; tbl: string; error: string; at: string };
export function SyncCard({ node, last, downloaded, conflicts }: { node: string | null; last: SyncStatus | null; downloaded: boolean; conflicts: SyncConflict[] }) {
  const tone = !last ? "neutral" : last.ok ? "green" : "amber";
  return (
    <Card className="mt-4 flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="font-bold">Cloud sync</h2>
        <Badge tone={tone}>{!last ? "not run yet" : last.ok ? (downloaded ? "synced" : "downloading") : "waiting"}</Badge>
        {node && <span className="text-[12px] text-ink-soft">this PC is node <span className="font-mono font-semibold">{node}</span></span>}
      </div>
      {last && (
        <p className="text-[12px] text-ink-soft">
          Last run {new Date(last.at).toLocaleString(undefined, { timeZone: displayTimeZone() })} — {last.pulled} received, {last.pushed} sent{last.waiting ? `, ${last.waiting} waiting for related records` : ""}.
          {last.error && <span className="block text-accent-2">{last.error}</span>}
          {!!last.refused && <span className="block text-accent-2">{last.refused} change{last.refused === 1 ? "" : "s"} from this PC could not be saved on the website — see Settings › Conflicts on the website.</span>}
        </p>
      )}
      <p className="text-[11.5px] text-ink-soft">Runs every minute while the internet is up. Bills are always saved on this PC first; a bill can only be changed on the PC (or website) that made it.</p>
      {conflicts.length > 0 && (
        <p className="mt-1 text-[12.5px]">
          <span className="font-semibold text-red-700">{conflicts.length} record(s) from sync need a look</span> —{" "}
          <Link href="/settings/conflicts" className="text-brand hover:underline">Settings › Conflicts</Link>
        </p>
      )}
    </Card>
  );
}
