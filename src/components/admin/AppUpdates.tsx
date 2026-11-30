"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { AdminHeader, Box, Empty, Pill } from "@/components/admin/ui";
import { fmtDateTime } from "@/lib/format";
import { checkForUpdates, rollBack, startUpdate, updateLog, updateProgress, type UpdateRun, type UpdatesView } from "@/lib/services/app-updates";

/** Super admin › Updates (mock-up docs/mockups/super-admin-updates.html). Polls while a request is waiting or running. */
const SUBTITLE = "Update the app on this server from GitHub. The app stays up: its two copies restart one at a time.";
const short = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : "—");
const mins = (a: string | null, b: string | null) => {
  if (!a) return "";
  const ms = (b ? new Date(b) : new Date()).getTime() - new Date(a).getTime();
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`;
};
const ago = (t: string) => { const m = Math.round((Date.now() - new Date(t).getTime()) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : fmtDateTime(t); };

function Result({ r, live }: { r: UpdateRun; live: string | null }) {
  if (r.state === "running") return <Pill tone="soft">Running</Pill>;
  if (r.state === "failed") {
    const at = r.steps.find((s) => s.state === "failed")?.label;
    return <><Pill tone="redsoft">{at ? `Stopped at ${at}` : "Stopped"}</Pill>{r.action === "update" && at !== "Restart" && at !== "Update databases" && <span className="ml-1.5 text-[12px] text-ink-soft">nothing changed</span>}</>;
  }
  if (r.action === "rollback") return <Pill tone="grey">Rolled back</Pill>;
  return r.to && r.to === live ? <Pill tone="blue">Live</Pill> : <Pill tone="grey">Replaced</Pill>;
}

function Steps({ run }: { run: UpdateRun }) {
  const all = [...run.steps, { key: "done", label: "Done", state: run.state === "ok" ? "done" : "pending", startedAt: null, endedAt: null } as UpdateRun["steps"][number]];
  return (
    <div className="mb-2.5 grid gap-1.5" style={{ gridTemplateColumns: `repeat(${all.length}, minmax(0, 1fr))` }}>
      {all.map((s) => (
        <div key={s.key} className={`border-t-4 pt-1.5 text-[12.5px] ${s.state === "done" ? "border-accent" : s.state === "running" ? "border-dashed border-accent" : s.state === "failed" ? "border-stop" : "border-line"}`}>
          <b className={`block text-[13px] ${s.state === "running" ? "text-accent" : s.state === "failed" ? "text-stop" : s.state === "done" ? "text-ink" : "text-ink-soft"}`}>
            {s.state === "done" ? "✓ " : s.state === "failed" ? "✕ " : ""}{s.label}{s.state === "running" ? "…" : ""}
          </b>
          <span className="text-ink-soft">{s.state === "running" ? `${mins(s.startedAt, null)} so far` : s.startedAt && s.endedAt ? mins(s.startedAt, s.endedAt) : ""}</span>
        </div>
      ))}
    </div>
  );
}

const LogBox = ({ lines, tall }: { lines: string[]; tall?: boolean }) => {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => { if (ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [lines]);
  return <pre ref={ref} className={`${tall ? "h-[60vh]" : "h-[190px]"} overflow-auto whitespace-pre rounded-lg border border-line-soft bg-zebra px-2.5 py-2 font-mono text-[12px] leading-[1.55] text-ink-soft`}>{lines.join("\n") || "Waiting for the update service…"}</pre>;
};

export function AppUpdates({ initial }: { initial: UpdatesView }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmUpdate, setConfirmUpdate] = useState(false);
  const [ref, setRef] = useState<string>("");
  const [log, setLog] = useState<{ id: string; lines: string[] } | null>(null);
  const { ask, confirmDialog } = useConfirm();
  // fresh figures from the server replace ours (adjusted while rendering, not from an effect)
  const [seenInitial, setSeenInitial] = useState(initial);
  if (seenInitial !== initial) { setSeenInitial(initial); setV(initial); }

  const live = v.running.sha;
  const active = v.waiting || v.status?.state === "running";
  const run = v.status;
  const updating = active && run?.action !== "check";

  // poll while something is waiting or running; when it ends, say how it went
  const was = useRef(active ? run?.id ?? "waiting" : null);
  const poll = useCallback(async () => {
    const r = await updateProgress({});
    if (!r.ok) return;
    setV(r.data);
    const now = r.data.waiting || r.data.status?.state === "running";
    if (was.current && !now && r.data.status) {
      const s = r.data.status;
      if (s.action === "check") toast(s.state === "ok" ? (r.data.remote?.newCount ? `${r.data.remote.newCount} new on GitHub` : "Up to date") : s.error ?? "Checking failed", s.state === "ok" ? undefined : "error");
      else toast(s.state === "ok" ? (s.action === "update" ? `Updated — ${short(s.to)} is live` : "Rolled back") : s.error ?? "It stopped", s.state === "ok" ? undefined : "error");
      router.refresh();
    }
    was.current = now ? r.data.status?.id ?? "waiting" : null;
  }, [router]);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(poll, 3000);
    return () => clearInterval(t);
  }, [active, poll]);

  const after = async (r: { ok: true } | { ok: false; error: { message: string } }) => {
    setBusy(null);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    was.current = "waiting";
    setV((x) => ({ ...x, waiting: true }));
    void poll();
  };
  const check = async () => { setBusy("check"); await after(await checkForUpdates({})); };
  const update = async () => { setConfirmUpdate(false); setBusy("update"); await after(await startUpdate({ ref: ref || null })); };
  const back = async () => {
    if (!v.previous) return;
    const ok = await ask({ title: `Roll back to ${v.previous.slice(-7)}?`, message: "The previous code goes back on, one copy at a time, in about a minute. Database changes made since stay.", confirmLabel: "Roll back" });
    if (!ok) return;
    setBusy("rollback"); await after(await rollBack({ release: v.previous }));
  };
  const openLog = async (id: string) => {
    const r = await updateLog({ id });
    if (r.ok) setLog({ id, lines: r.data.lines }); else toast(r.error.message, "error");
  };

  if (!v.available) {
    return (
      <div className="flex flex-col gap-3">
      <AdminHeader title="Updates" subtitle={SUBTITLE} />
      <Box title="Not on this server" pad>
        <p className="text-[13.5px] text-ink-soft">
          Updates from GitHub work on the VPS copy of the app, after its one-time setup (<span className="font-mono">deploy/vps/UPDATES.md</span>). This server
          {live ? <> runs <span className="font-mono text-ink">{short(live)}</span></> : " has no version file"}; it is updated by its own deploy (Cloudflare, or <span className="font-mono">git pull</span> in development).
        </p>
      </Box>
      </div>
    );
  }

  const remote = v.remote;
  const behind = remote && remote.running === live ? remote.newCount : null;
  const head = remote?.head;
  const runningCommit = remote?.runningCommit && remote.runningCommit.sha === live ? remote.runningCommit : null;
  const lastRelease = v.history.find((h) => h.state === "ok" && h.to === live);
  const tags = remote?.tags ?? [];

  return (
    <div className="flex flex-col gap-3">
      <AdminHeader title="Updates" subtitle={SUBTITLE} actions={<>
        <Button variant="secondary" disabled={!!busy || active} onClick={check}>{busy === "check" || (active && run?.action === "check") ? "Checking…" : "Check for updates"}</Button>
        <Button disabled={!!busy || active} onClick={() => { setRef(""); setConfirmUpdate(true); }}>{updating ? "Updating…" : "Update now"}</Button>
      </>} />

      {run && run.action !== "check" && (active || (run.state === "failed" && run.id === v.history[0]?.id)) && (
        <Box pad title={<>
          {run.action === "rollback" ? "Rolling back" : <>Updating to <span className="font-mono">{short(run.to) === "—" ? run.ref ?? "main" : short(run.to)}</span></>}
          {run.state === "running" ? <Pill tone="soft">Running · {mins(run.startedAt, null)}</Pill> : run.state === "failed" ? <Pill tone="redsoft">Stopped</Pill> : null}
          <span className="ml-auto text-[12.5px] font-normal text-ink-soft">started by {run.by} at {fmtDateTime(run.startedAt)}</span>
        </>}>
          <Steps run={run} />
          <LogBox lines={v.log} />
          {run.state === "running" && <p className="mt-2.5 rounded-lg bg-brand-soft px-3 py-2 text-[13px] text-accent-2">The live app is still the old version and working normally. It switches over at Restart. Closing this page doesn&apos;t stop the update.</p>}
          {run.state === "failed" && run.error && <p className="mt-2.5 rounded-lg bg-stop-soft px-3 py-2 text-[13px] text-stop">{run.error}</p>}
        </Box>
      )}
      {v.waiting && run?.state !== "running" && <p className="rounded-lg bg-brand-soft px-3 py-2 text-[13px] text-accent-2">Waiting for the update service to pick up the request…</p>}

      <div className="grid gap-3 lg:grid-cols-2">
        <Box pad title={<>Running now <Pill tone="soft">Live</Pill></>}>
          <dl className="grid grid-cols-[120px_1fr] gap-x-2.5 gap-y-1 text-[13.5px] [&>dt]:text-ink-soft">
            <dt>Version</dt><dd><span className="font-mono">{short(live)}</span>{(runningCommit?.subject ?? lastRelease?.toSubject) && <> · {runningCommit?.subject ?? lastRelease?.toSubject}</>}</dd>
            <dt>Released</dt><dd>{v.running.releasedAt ? fmtDateTime(v.running.releasedAt) : "—"}{lastRelease && <> · by {lastRelease.by} · took {mins(lastRelease.startedAt, lastRelease.endedAt)}</>}</dd>
            <dt>Branch</dt><dd>{remote?.branch ?? "main"}</dd>
            <dt>Release folder</dt><dd className="font-mono text-[12.5px]">{v.running.release ?? "—"}</dd>
          </dl>
        </Box>
        <Box pad title={<>On GitHub {behind ? <Pill tone="blue">{behind} new</Pill> : behind === 0 ? <Pill tone="grey">Up to date</Pill> : null}<span className="ml-auto text-[12.5px] font-normal text-ink-soft">{remote ? `checked ${ago(remote.checkedAt)}` : "not checked yet"}</span></>}>
          {!remote ? <p className="text-[13px] text-ink-soft">Check for updates to see what is new since this version.</p> : (
            <>
              <div className="max-h-[180px] overflow-auto rounded-lg border border-line-soft">
                {(behind === 0 ? [head!] : remote.commits).slice(0, 20).map((c) => (
                  <div key={c.sha} className="grid grid-cols-[66px_1fr_auto] gap-2.5 border-t border-line-soft px-2.5 py-1.5 text-[13px] first:border-t-0">
                    <span className="font-mono font-medium text-brand">{short(c.sha)}</span>
                    <span className="truncate" title={c.subject}>{c.subject}</span>
                    <span className="text-right text-[12px] text-ink-soft">{fmtDateTime(c.date)}</span>
                  </div>
                ))}
              </div>
              {!!behind && remote.migrations.length > 0 && <p className="mt-2 text-[12.5px] text-ink-soft">Has database changes ({remote.migrations.map((m) => m.slice(0, 4)).join(", ")}) — they run before the restart.</p>}
              {remote.newCount == null && <p className="mt-2 text-[12.5px] text-ink-soft">The running version isn&apos;t on GitHub&apos;s {remote.branch}; showing its latest changes.</p>}
            </>
          )}
        </Box>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Box pad title="Go back">
          {v.previous ? (
            <>
              <p className="text-[13.5px]">The release before this one: <span className="font-mono">{v.previous}</span></p>
              <p className="mt-1.5 text-[12.5px] text-ink-soft">Puts the previous code back in about a minute. Database changes made since stay (they are written so old code still works with them).</p>
              <Button variant="secondary" className="mt-2.5 !text-stop" disabled={!!busy || active} onClick={back}>Roll back to {v.previous.slice(-7)}</Button>
            </>
          ) : <p className="text-[13px] text-ink-soft">No earlier release on the server yet.</p>}
        </Box>
        <Box pad title="How it updates">
          <p className="text-[13px] text-ink-soft">Get the code → Install → Build (at low priority, so other apps on the server aren&apos;t slowed) → Update the databases → Restart copy 1, then copy 2 (each must be healthy, or the old version comes straight back) → Done. About 8–12 minutes. Only one update runs at a time.</p>
        </Box>
      </div>

      <Box title="Past updates">
        {v.history.length === 0 ? <Empty>No updates from this screen or the command line yet.</Empty> : (
          <table className="dt">
            <thead><tr><th>When</th><th>From → to</th><th>By</th><th>Took</th><th>Result</th><th></th></tr></thead>
            <tbody>{v.history.map((h) => (
              <tr key={h.id}>
                <td className="whitespace-nowrap">{fmtDateTime(h.startedAt)}</td>
                <td className="font-mono">{short(h.from)} → {h.to ? short(h.to) : h.ref ?? h.release?.slice(-7) ?? "main"}</td>
                <td>{h.by}</td>
                <td>{mins(h.startedAt, h.endedAt)}</td>
                <td><Result r={h} live={live} />{h.state === "failed" && h.error && <span className="block max-w-[420px] truncate text-[12px] text-ink-soft" title={h.error}>{h.error}</span>}</td>
                <td><button className="font-medium text-accent hover:underline" onClick={() => openLog(h.id)}>Log</button></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Box>

      {confirmUpdate && (
        <Modal title="Update the live app?" onClose={() => setConfirmUpdate(false)} width="w-[500px]">
          <div className="flex flex-col gap-3 text-[13.5px]">
            <Field label="Update to">
              <Select value={ref} onChange={(e) => setRef(e.target.value)}>
                <option value="">{remote?.branch ?? "main"}{head ? ` · ${short(head.sha)} (latest)` : ""}</option>
                {tags.map((t) => <option key={t} value={t}>{t}</option>)}
              </Select>
            </Field>
            <ul className="list-disc pl-5 text-ink-soft">
              <li>Every business uses the new version when it finishes (about 10 minutes).</li>
              <li>The app stays up; the two copies restart one at a time.</li>
              <li>Databases update first{behind && remote?.migrations.length ? ` (${remote.migrations.map((m) => m.slice(0, 4)).join(", ")})` : ""}. Roll back puts old code back, not old data.</li>
              <li>If the build fails, nothing changes.</li>
            </ul>
            <p className="rounded-lg bg-brand-soft px-3 py-2 text-[13px] text-accent-2">Run the checks (typecheck, tests) before pushing: the server build skips them to fit in its memory.</p>
            <div className="flex justify-end gap-2 border-t border-line-soft pt-3">
              <Button variant="secondary" onClick={() => setConfirmUpdate(false)}>Cancel</Button>
              <Button onClick={update}>Update to {ref || (head ? short(head.sha) : remote?.branch ?? "main")}</Button>
            </div>
          </div>
        </Modal>
      )}
      {log && <Modal title={<>Log · <span className="font-mono">{log.id}</span></>} onClose={() => setLog(null)} width="w-[900px]"><LogBox lines={log.lines} tall /></Modal>}
      {confirmDialog}
    </div>
  );
}
