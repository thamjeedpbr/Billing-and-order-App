"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useTimeZone } from "@/components/phone/CountryContext";
import { desktop } from "@/lib/desktop";
import { fmtDateTime, fmtTime } from "@/lib/format";
import type { HubNow, HubProbe, HubSample } from "@/lib/desktop/hub";
import type { HubAlert, OffPcInfo, SyncInfo } from "@/lib/desktop/hub-checks";
import { DISK_LOW_BYTES } from "@/lib/desktop/hub-checks";
import { ago, fmtBytes, fmtSpan } from "./fmt";

/** Settings › Shop PC › Health (docs/18 §7h). Refreshes every 10 s while the page is visible. */
export function ShopPcHealth({ now: n, history, hours, probe, sync, direct, address, alerts, offPc = null }: {
  now: HubNow; history: HubSample[]; hours: number; probe: HubProbe | null; sync: SyncInfo; direct: boolean; address: string | null; alerts: HubAlert[];
  /** docs/38: copies off this PC (Settings › Backups) */
  offPc?: OffPcInfo | null;
}) {
  const router = useRouter();
  const tz = useTimeZone();
  // the server's time of reading (the page refreshes every 10 s): render stays pure and matches the server's HTML
  const clock = n.at;
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, 10_000);
    return () => clearInterval(t);
  }, [router]);
  const memPct = n.memTotal ? (n.memUsed / n.memTotal) * 100 : 0;
  const diskUsed = n.diskTotal && n.diskFree != null ? ((n.diskTotal - n.diskFree) / n.diskTotal) * 100 : null;
  const diskLow = n.diskFree != null && n.diskTotal != null && (n.diskFree < DISK_LOW_BYTES || n.diskFree / n.diskTotal < 0.05);
  const backupOld = probe?.backupDir != null && (!probe.lastBackupAt || clock - probe.lastBackupAt > 48 * 3600_000);
  const offPcOld = !!offPc?.places && (!offPc.lastOkAt || clock - offPc.lastOkAt > 48 * 3600_000);
  const [syncing, setSyncing] = useState(false);
  const syncNow = async () => {
    const h = desktop()?.hub;
    if (!h) return toast("Open this page in the desktop app on the shop PC", "error");
    setSyncing(true);
    const ok = await h.syncNow();
    toast(ok ? "Syncing now" : "Cloud sync isn't set up on this PC", ok ? "success" : "error");
    setTimeout(() => { setSyncing(false); router.refresh(); }, 3000);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3 rounded-[10px] border border-l-[5px] border-line border-l-accent bg-white px-3.5 py-2.5">
        <span className="rounded-full bg-accent px-2.5 py-0.5 text-[12px] font-semibold text-white">Running</span>
        <div className="min-w-0 flex-1">
          <div className="text-[17px] font-semibold">{n.pc}{address ? <span className="font-normal text-ink-soft"> · {address}</span> : null}</div>
          <div className="text-[13px] text-ink-soft">
            {n.os} · App {probe?.appVersion ?? "—"} · PC on for {fmtSpan(n.uptimeS)} · app running {fmtSpan(n.appUptimeS)} · {n.devicesOnline} device{n.devicesOnline === 1 ? "" : "s"} online · last bill {n.lastBillAt ? ago(n.lastBillAt, clock) : "—"}
          </div>
        </div>
        <div className="text-right text-[13px]">
          <div className="text-ink-soft">Cloud sync</div>
          <b>{direct ? "One shared database" : !sync.on ? "Not set up" : sync.ok ? `Up to date · ${ago(sync.at, clock)}` : "Not working"}</b>
        </div>
      </div>

      {alerts.length > 0 && <div className="flex flex-col gap-1.5">
        {alerts.map((a) => (
          <div key={a.title} className={`flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-[13px] ${a.tone === "error" ? "bg-stop-soft text-[#7a1c1c]" : "bg-brand-soft text-brand"}`}>
            <b className={a.tone === "error" ? "text-stop" : ""}>{a.title}</b><span className="min-w-0 flex-1">{a.text}</span>
            {a.tab && <Link href={`/settings/shop-pc?tab=${a.tab}`} className="font-semibold underline">Open {a.tab === "devices" ? "Devices" : "Network"}</Link>}
          </div>
        ))}
      </div>}

      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6">
        <Tile label="CPU" value={`${Math.round(n.cpuPct)} %`} bar={n.cpuPct} warn={n.cpuPct > 90} note={`${n.cores} cores`} />
        <Tile label="Memory" value={`${fmtBytes(n.memUsed)} / ${fmtBytes(n.memTotal)}`} bar={memPct} warn={memPct > 92} note={`App ${fmtBytes(n.appRss)}`} />
        <Tile label="Disk free" value={fmtBytes(n.diskFree)} bar={diskUsed} warn={diskLow} note={diskUsed != null ? `${Math.round(diskUsed)}% used of ${fmtBytes(n.diskTotal)}` : "—"} />
        <Tile label="Devices online" value={String(n.devicesOnline)} note="Seen in the last 3 min" />
        <Tile label="Database" value={fmtBytes(n.dbBytes)} bar={n.dbConnections != null && n.dbMaxConnections ? (n.dbConnections / n.dbMaxConnections) * 100 : null}
          note={n.dbConnections != null ? `${n.dbConnections} connections of ${n.dbMaxConnections ?? "?"}` : "—"} />
        <Tile label="Last backup" value={direct ? "Provider" : probe?.lastBackupAt ? fmtTime(probe.lastBackupAt, tz) : "None"} warn={backupOld || offPcOld}
          note={direct ? "Kept by your database provider"
            : offPc?.places ? (offPc.lastOkAt ? `Off this PC ${fmtDateTime(offPc.lastOkAt, tz)}` : "Not copied off this PC yet")
            : probe?.lastBackupAt ? `${fmtDateTime(probe.lastBackupAt, tz)} · only on this PC` : probe ? "This PC backs up daily" : "Checking…"} />
      </div>

      <div className="flex flex-col gap-3 lg:flex-row">
        <div className="min-w-0 flex-1 rounded-[10px] border border-line bg-white px-3.5 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[15px] font-semibold">Last {hours === 1 ? "hour" : hours === 168 ? "7 days" : "24 hours"}</h2>
            <div className="flex flex-wrap items-center gap-3 text-[12px] text-ink-soft">
              <span><i className="mr-1 inline-block h-[3px] w-3 rounded bg-[#1A5FE0] align-middle" />CPU %</span>
              <span><i className="mr-1 inline-block h-[3px] w-3 rounded bg-[#0B3D91] align-middle" />Memory %</span>
              <span><i className="mr-1 inline-block h-[3px] w-3 rounded bg-[#9BB6E8] align-middle" />Devices online</span>
              <span className="flex overflow-hidden rounded-lg border border-line">
                {[1, 24, 168].map((h) => <Link key={h} href={`/settings/shop-pc?tab=health&h=${h}`} className={`border-r border-line px-2.5 py-1 font-semibold last:border-r-0 ${h === hours ? "bg-brand-soft text-brand" : "text-ink-soft"}`}>{h === 168 ? "7 days" : `${h} h`}</Link>)}
              </span>
            </div>
          </div>
          <Chart data={history} hours={hours} tz={tz} t1={clock} />
        </div>
        <div className="rounded-[10px] border border-line bg-white px-3.5 py-2.5 lg:w-[340px]">
          <h2 className="text-[15px] font-semibold">Cloud sync</h2>
          {direct ? <p className="mt-2 text-[13px] text-ink-soft">This PC works straight on your business&apos;s own database, shared with the website — nothing to sync.</p>
            : !sync.on ? <p className="mt-2 text-[13px] text-ink-soft">This PC isn&apos;t synced with the website (your plan or setup keeps the data on this PC only).</p>
            : <>
              <dl className="mt-2 grid grid-cols-[130px_1fr] gap-x-2.5 gap-y-1 text-[13px]">
                <dt className="text-ink-soft">Last sync</dt><dd className="font-medium">{sync.ok ? "Worked" : "Failed"} · {ago(sync.at, clock)}</dd>
                <dt className="text-ink-soft">Waiting to upload</dt><dd className="font-medium">{sync.waiting} change{sync.waiting === 1 ? "" : "s"}</dd>
                <dt className="text-ink-soft">Conflicts</dt><dd className="font-medium">{sync.conflicts ? <Link className="text-accent underline" href="/settings/conflicts">{sync.conflicts} to look at</Link> : "None"}</dd>
                {sync.error && <><dt className="text-ink-soft">Error</dt><dd className="font-medium text-stop">{sync.error}</dd></>}
              </dl>
              <div className="mt-2.5"><Button type="button" variant="secondary" disabled={syncing} onClick={() => void syncNow()}>{syncing ? "Syncing…" : "Sync now"}</Button></div>
            </>}
        </div>
      </div>
    </div>
  );
}

function Tile({ label, value, bar, warn, note }: { label: string; value: string; bar?: number | null; warn?: boolean; note: string }) {
  return (
    <div className={`rounded-[10px] border bg-white px-3 py-2 ${warn ? "border-[#e7b5b5]" : "border-line"}`}>
      <div className="text-[12.5px] text-ink-soft">{label}</div>
      <div className={`mt-0.5 text-[20px] font-semibold tabular-nums ${warn ? "text-stop" : ""}`}>{value}</div>
      {bar != null && <div className="mt-1.5 h-1.5 overflow-hidden rounded bg-line-soft"><i className={`block h-full ${warn ? "bg-stop" : "bg-accent"}`} style={{ width: `${Math.min(100, Math.max(0, bar))}%` }} /></div>}
      <div className="mt-1 truncate text-[12px] text-ink-soft" title={note}>{note}</div>
    </div>
  );
}

/** CPU and memory (0–100 %) and devices online (scaled to the busiest moment), over the chosen window. */
function Chart({ data, hours, tz, t1 }: { data: HubSample[]; hours: number; tz: string | null; t1: number }) {
  const W = 800, H = 150, top = 6, bottom = 18;
  if (data.length < 2) return <div className="grid h-[150px] place-items-center text-[13px] text-ink-soft">The chart fills in as this PC records a sample every minute.</div>;
  const t0 = t1 - hours * 3600_000;
  const x = (at: string) => ((new Date(at).getTime() - t0) / (t1 - t0)) * W;
  const y = (v: number, max: number) => top + (1 - Math.min(1, v / max)) * (H - top - bottom);
  const maxDev = Math.max(1, ...data.map((d) => d.devices));
  const line = (f: (d: HubSample) => number, max: number) => data.map((d, i) => `${i ? "L" : "M"}${x(d.at).toFixed(1)} ${y(f(d), max).toFixed(1)}`).join(" ");
  const ticks = Array.from({ length: 5 }, (_, i) => t0 + ((t1 - t0) * i) / 4);
  const label = (t: number) => (hours > 24 ? new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: tz ?? undefined }) : new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz ?? undefined }));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="mt-1 block h-[150px] w-full" role="img" aria-label="CPU, memory and devices online over time">
      <g stroke="#E6ECF5">{[0, 50, 100].map((v) => <line key={v} x1="0" x2={W} y1={y(v, 100)} y2={y(v, 100)} />)}</g>
      <path d={`${line((d) => d.devices, maxDev)} L${x(data[data.length - 1]!.at).toFixed(1)} ${H - bottom} L${x(data[0]!.at).toFixed(1)} ${H - bottom}Z`} fill="#E8F0FD" />
      <path d={line((d) => d.devices, maxDev)} fill="none" stroke="#9BB6E8" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <path d={line((d) => d.mem, 100)} fill="none" stroke="#0B3D91" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <path d={line((d) => d.cpu, 100)} fill="none" stroke="#1A5FE0" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <g fill="#7A869C" fontSize="11">{ticks.map((t, i) => <text key={t} x={(i / 4) * W} y={H - 3} textAnchor={i === 0 ? "start" : i === 4 ? "end" : "middle"}>{i === 4 ? "now" : label(t)}</text>)}</g>
    </svg>
  );
}
