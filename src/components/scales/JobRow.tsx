import { Badge } from "@/components/ui";
import { fmtDateTime } from "@/lib/format";
import { JobActions } from "./ScaleButtons";

/** docs/35 — one scale send in the log. */
const STATUS: Record<string, { label: string; tone: "green" | "red" | "amber" | "neutral" | "blue" }> = {
  queued: { label: "Waiting for the shop PC", tone: "amber" }, sent: { label: "Sending…", tone: "blue" }, done: { label: "Done", tone: "green" }, failed: { label: "Failed", tone: "red" }, cancelled: { label: "Cancelled", tone: "neutral" },
};
export function JobRow({ j, canSend }: { j: { id: number; scale: string; kind: string; mode: string; itemCount: number; status: string; attempts: number; lastError: string | null; reply: string | null; createdAt: Date; by: string | null }; canSend: boolean }) {
  const st = STATUS[j.status] ?? { label: j.status, tone: "neutral" as const };
  return (
    <tr>
      <td className="whitespace-nowrap text-ink-soft">{fmtDateTime(j.createdAt)}{j.by ? <div className="text-[11.5px]">{j.by}</div> : <div className="text-[11.5px]">automatic</div>}</td>
      <td className="font-semibold">{j.scale}</td>
      <td>{j.kind === "test" ? "Connection test" : `${j.itemCount} item${j.itemCount === 1 ? "" : "s"} · ${j.mode === "changes" ? "changes" : "all"}`}</td>
      <td><Badge tone={st.tone}>{st.label}</Badge>{j.attempts > 1 && <span className="ml-1 text-[11.5px] text-ink-soft">try {j.attempts}</span>}
        {j.lastError && <div className="text-[12px] text-red-700">{j.lastError}</div>}{j.reply && <div className="max-w-[360px] truncate font-mono text-[11.5px] text-ink-soft" title={j.reply}>{j.reply}</div>}</td>
      <td className="text-right">{canSend && <JobActions id={j.id} status={j.status} />}</td>
    </tr>
  );
}
