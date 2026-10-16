import { Badge, Card } from "@/components/ui";
import type { SyncStatus } from "@/lib/sync/client";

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
          Last run {new Date(last.at).toLocaleString()} — {last.pulled} received, {last.pushed} sent{last.waiting ? `, ${last.waiting} waiting for related records` : ""}.
          {last.error && <span className="block text-amber-700">{last.error}</span>}
        </p>
      )}
      <p className="text-[11.5px] text-ink-soft">Runs every minute while the internet is up. Bills are always saved on this PC first; a bill can only be changed on the PC (or website) that made it.</p>
      {conflicts.length > 0 && (
        <div className="mt-1">
          <div className="text-[12.5px] font-semibold text-red-700">{conflicts.length} record(s) could not be applied</div>
          <ul className="mt-1 text-[12px]">
            {conflicts.slice(0, 20).map((c) => <li key={c.id} className="border-t border-line py-1"><span className="font-mono">{c.tbl}</span> — {c.error} <span className="text-ink-soft">({new Date(c.at).toLocaleString()})</span></li>)}
          </ul>
        </div>
      )}
    </Card>
  );
}
