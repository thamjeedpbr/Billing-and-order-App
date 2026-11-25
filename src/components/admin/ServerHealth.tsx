"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui";
import { AdminHeader, Box, Empty, Facts, Pill } from "@/components/admin/ui";
import { fmtBytes } from "@/components/admin/SizeBar";
import { fmtDateTime } from "@/lib/format";
import { serverHealthNow, type ServerHealth as View } from "@/lib/services/server-health";

/** Super admin › Server: the VPS's CPU, memory, disks, the app's two copies, the database and the job queue. */
const REFRESH_MS = 10_000;
const pct = (x: number | null | undefined) => (x == null ? "—" : `${Math.round(x * 100)}%`);
const dur = (sec: number) => {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
};
/** How long before `at` (the moment the figures were read, not the clock: the server's and the browser's first render must print the same text). */
const sinceAt = (iso: string | null, at: string) => (iso ? dur(Math.max(0, (new Date(at).getTime() - new Date(iso).getTime()) / 1000)) : "—");
const bytes = (n: number | null | undefined) => (n == null ? "—" : fmtBytes(n));

function Bar({ share }: { share: number }) {
  return <span className="mt-1 block h-[5px] overflow-hidden rounded bg-line-soft"><i className={`block h-full rounded ${share >= 0.9 ? "bg-stop" : "bg-accent"}`} style={{ width: `${Math.min(100, Math.round(share * 100))}%` }} /></span>;
}

const HEALTH: Record<string, ["blue" | "redsoft" | "red", string]> = { up: ["blue", "Running"], db_down: ["redsoft", "Running · no database"], down: ["red", "Down"] };

export function ServerHealth({ initial }: { initial: View }) {
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    setBusy(true);
    const r = await serverHealthNow({}).catch(() => null);
    setBusy(false);
    if (r?.ok) setV(r.data);
  }, []);
  // refresh while the screen is visible
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, REFRESH_MS);
    return () => clearInterval(t);
  }, [refresh]);

  const m = v.machine, a = v.app;
  const since = (iso: string | null) => sinceAt(iso, v.at);
  const ready = v.jobs.rows.reduce((s, r) => s + r.ready, 0);
  const stuck = v.jobs.rows.reduce((s, r) => s + r.stuck, 0);
  const failed = v.jobs.rows.reduce((s, r) => s + r.failedDay, 0);
  const oldest = v.jobs.rows.map((r) => r.oldestReady).filter(Boolean).sort()[0] ?? null;

  return (
    <div className="flex flex-col gap-3.5">
      <AdminHeader title="Server"
        subtitle={v.host === "workers" ? "The app runs on Cloudflare Workers: there is no server of its own to look at. The database and the job queue are below."
          : v.host === "vps" ? `How the VPS is doing. Refreshes every ${REFRESH_MS / 1000} s while this screen is open.`
          : "This copy of the app isn't running in the VPS set-up (deploy/vps), so it shows the machine it runs on."}
        actions={<><span className="text-[12.5px] text-ink-soft">{fmtDateTime(v.at)}</span><Button variant="secondary" disabled={busy} onClick={() => void refresh()}>{busy ? "Refreshing…" : "Refresh"}</Button></>} />

      {m && (
        <>
          <Facts items={[
            { label: "CPU in use", value: pct(m.cpu?.busy), bar: m.cpu?.busy ?? null, hint: m.cpu ? `${m.cores} cores${m.cpu.iowait >= 0.01 ? ` · disk wait ${pct(m.cpu.iowait)}` : ""}${m.cpu.steal >= 0.01 ? ` · stolen ${pct(m.cpu.steal)}` : ""}` : `${m.cores} cores`, tone: (m.cpu?.busy ?? 0) >= 0.9 ? "red" : undefined },
            { label: "Load (1 / 5 / 15 min)", value: m.load.join(" / "), hint: m.load[1] > m.cores ? "More work than cores" : `${m.cores} cores`, tone: m.load[1] > m.cores ? "red" : undefined },
            { label: "Memory used", value: `${fmtBytes(m.memory.used)} of ${fmtBytes(m.memory.total)}`, bar: m.memory.used / m.memory.total, hint: `${fmtBytes(m.memory.available)} free`, tone: m.memory.available / m.memory.total < 0.1 ? "red" : undefined },
            { label: "Swap used", value: m.memory.swapTotal ? `${fmtBytes(m.memory.swapUsed)} of ${fmtBytes(m.memory.swapTotal)}` : "No swap", bar: m.memory.swapTotal ? m.memory.swapUsed / m.memory.swapTotal : null },
            { label: "Up for", value: dur(m.uptimeSec), hint: m.hostname },
            { label: "System", value: <span className="text-[14px]">{m.os}</span>, hint: a ? `Node ${a.node}` : undefined },
          ]} />

          <Box title="Disks">
            {m.disks.length ? (
              <table className="w-full text-[13.5px]">
                <thead><tr className="border-y border-line-soft bg-zebra text-left text-[12.5px] text-ink-soft"><th className="px-3.5 py-2 font-medium">Mounted at</th><th className="px-3.5 py-2 font-medium">Device</th><th className="px-3.5 py-2 font-medium">Used</th><th className="px-3.5 py-2 text-right font-medium">Free</th></tr></thead>
                <tbody>
                  {m.disks.map((d) => {
                    const share = d.size ? d.used / d.size : 0;
                    return (
                      <tr key={d.device} className="border-b border-line-soft last:border-b-0">
                        <td className="px-3.5 py-2 font-mono text-[13px]">{d.mount}</td>
                        <td className="px-3.5 py-2 text-ink-soft">{d.device}{d.type ? ` · ${d.type}` : ""}</td>
                        <td className="w-[38%] px-3.5 py-2"><span className={share >= 0.9 ? "font-semibold text-stop" : ""}>{fmtBytes(d.used)}</span><span className="text-[12px] text-ink-soft"> of {fmtBytes(d.size)} · {pct(share)}</span><Bar share={share} /></td>
                        <td className={`px-3.5 py-2 text-right ${share >= 0.9 ? "font-semibold text-stop" : ""}`}>{fmtBytes(d.free)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : <Empty>No disk could be read.</Empty>}
          </Box>
        </>
      )}

      {a && (
        <Box title="The app" link={{ href: "/admin/updates", label: "Updates" }}>
          {a.instances.length ? (
            <table className="w-full text-[13.5px]">
              <thead><tr className="border-y border-line-soft bg-zebra text-left text-[12.5px] text-ink-soft"><th className="px-3.5 py-2 font-medium">Copy</th><th className="px-3.5 py-2 font-medium">Status</th><th className="px-3.5 py-2 text-right font-medium">Memory</th><th className="px-3.5 py-2 text-right font-medium">CPU</th><th className="px-3.5 py-2 text-right font-medium">Running for</th></tr></thead>
              <tbody>
                {a.instances.map((i) => {
                  const [tone, label] = HEALTH[i.health]!;
                  return (
                    <tr key={i.port} className="border-b border-line-soft last:border-b-0">
                      <td className="px-3.5 py-2"><b>{i.unit.replace(/\.service$/, "")}</b>{i.self && <span className="ml-1.5 text-[12px] text-ink-soft">this page came from it</span>}</td>
                      <td className="px-3.5 py-2"><Pill tone={tone}>{label}</Pill></td>
                      <td className="px-3.5 py-2 text-right">{bytes(i.memory)}</td>
                      <td className="px-3.5 py-2 text-right">{i.cpu == null ? "—" : `${Math.round(i.cpu * 100)}% of a core`}</td>
                      <td className="px-3.5 py-2 text-right">{since(i.startedAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : <Empty>This process: {fmtBytes(a.rss)} memory ({fmtBytes(a.heapUsed)} in use by JavaScript), process {a.pid}.</Empty>}
          <dl className="grid grid-cols-1 gap-x-6 gap-y-1 border-t border-line-soft px-3.5 py-2.5 text-[13px] sm:grid-cols-3">
            {a.slice && <div><dt className="text-[12px] text-ink-soft">Both copies together</dt><dd>{bytes(a.slice.memory)}{a.slice.memoryMax ? ` of ${fmtBytes(a.slice.memoryMax)} allowed` : ""}{a.slice.cores ? ` · at most ${a.slice.cores} core${a.slice.cores === 1 ? "" : "s"}` : ""}</dd></div>}
            <div><dt className="text-[12px] text-ink-soft">Releases on disk</dt><dd>{a.releases == null ? "—" : `${a.releases} (the live one${a.releases > 1 ? " and the one before, for Roll back" : ""})`}</dd></div>
            <div><dt className="text-[12px] text-ink-soft">Update build</dt><dd>{a.build.running ? <>Running{a.build.memory ? ` · ${fmtBytes(a.build.memory)}` : ""} — <Link href="/admin/updates" className="text-accent hover:underline">follow it</Link></> : "Not running"}</dd></div>
          </dl>
        </Box>
      )}

      <div className="grid gap-3.5 lg:grid-cols-[1fr_2fr]">
        <Box title="Database">
          {v.database.error ? <Empty>{v.database.error}</Empty> : (
            <>
              <p className="px-3.5 pb-2 text-[13.5px]"><b className="text-[18px]">{bytes(v.database.size)}</b> <span className="text-ink-soft">this server&apos;s main database</span></p>
              <table className="w-full text-[13px]"><tbody>
                {v.database.tables.map((t) => <tr key={t.name} className="border-t border-line-soft"><td className="px-3.5 py-1.5 font-mono text-[12.5px]">{t.name}</td><td className="px-3.5 py-1.5 text-right">{fmtBytes(t.size)}</td></tr>)}
              </tbody></table>
            </>
          )}
          <p className="border-t border-line-soft px-3.5 py-2 text-[12.5px] text-ink-soft">Businesses with their own database: <Link href="/admin/databases" className="text-accent hover:underline">Databases</Link></p>
        </Box>

        <Box title={<>Job queue {stuck > 0 ? <Pill tone="red">{stuck} stuck</Pill> : ready > 0 ? <Pill tone="soft">{ready} waiting</Pill> : <Pill tone="blue">Empty</Pill>}</>}>
          {v.jobs.error ? <Empty>{v.jobs.error}</Empty> : (
            <>
              <p className="px-3.5 pb-2 text-[13px] text-ink-soft">
                Background work in the main database (light jobs run every 5 minutes, 5 at a time). Last job finished {v.jobs.lastDone ? `${since(v.jobs.lastDone)} ago` : "—"}
                {oldest ? <> · oldest waiting {since(oldest)}</> : null}{failed > 0 ? <> · <span className="text-stop">{failed} failed today</span></> : null}.
              </p>
              {v.jobs.rows.length ? (
                <table className="w-full text-[13px]">
                  <thead><tr className="border-y border-line-soft bg-zebra text-left text-[12.5px] text-ink-soft"><th className="px-3.5 py-2 font-medium">Job</th><th className="px-3.5 py-2 text-right font-medium">Waiting</th><th className="px-3.5 py-2 text-right font-medium">Later</th><th className="px-3.5 py-2 text-right font-medium">Running</th><th className="px-3.5 py-2 text-right font-medium">Failed today</th></tr></thead>
                  <tbody>
                    {v.jobs.rows.map((r) => (
                      <tr key={`${r.kind}-${r.class}`} className="border-b border-line-soft last:border-b-0">
                        <td className="px-3.5 py-1.5"><span className="font-mono text-[12.5px]">{r.kind}</span> <span className="text-[12px] text-ink-soft">{r.class}</span></td>
                        <td className="px-3.5 py-1.5 text-right">{r.ready || "—"}{r.oldestReady && <span className="block text-[11.5px] text-ink-soft">{since(r.oldestReady)}</span>}</td>
                        <td className="px-3.5 py-1.5 text-right">{r.later || "—"}</td>
                        <td className={`px-3.5 py-1.5 text-right ${r.stuck ? "font-semibold text-stop" : ""}`}>{r.running || "—"}{r.stuck ? ` (${r.stuck} stuck)` : ""}</td>
                        <td className={`px-3.5 py-1.5 text-right ${r.failedDay ? "text-stop" : ""}`}>{r.failedDay || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <Empty>Nothing waiting, running or failed today.</Empty>}
            </>
          )}
        </Box>
      </div>
    </div>
  );
}
