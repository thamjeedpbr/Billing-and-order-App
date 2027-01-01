"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Stat, STAT_STRIP } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { MoreMenu } from "@/components/ui/RowMenu";
import { toast } from "@/components/ui/toast";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { zatcaChainCheckAction, zatcaRetryAction, zatcaSendUnitAction, zatcaSignMissingAction } from "./actions";

export type MonitorDevice = {
  id: number; shop: string | null; env: string; status: string; common_name: string; serial_number: string; icv: number; certExpiresAt: string | null; certDays: number | null;
  in_range: number; waiting: number; rejected: number; warnings: number; last_doc_no: string | null; lastBillAt: string | null; lastOkAt: string | null;
  downSince: string | null; down_http: number | null; down_msg: string | null; health: "working" | "failing" | "unused" | "test" | "retired";
  /** docs/36 M4: sends in the last 24 h, how many ZATCA answered, average answer time (24 h, else 7 days) */
  sends24: number; ok24: number; avgMs: number | null;
  /** docs/36 §9 — a PC's device seen on the website: which PC, and when that PC last sent its records up */
  pc: string | null; copiedAt: string | null;
};
export type MonitorStats = { signed: number; reported: number; cleared: number; warning: number; pending: number; rejected: number; oldest_hours: number | null; notSigned: number; dueSoon: number; late: number };
export type MonitorTrendDay = { day: string; accepted: number; warning: number; rejected: number; waiting: number; ms: number | null };
export type MonitorQueue = { queued: number; oldestMinutes: number | null; stuck: number; failed7: number; lastTick: string | null; stale: boolean; agoMinutes: number | null; scheduled: number; nextAt: string | null };
export type MonitorAlert = { tone: "red" | "blue"; text: string; href?: string; link?: string };
export type MonitorProblem = { code: string; message: string; bills: number; rejected: boolean; hint: string | null };

const MODE: Record<string, string> = { production: "Live", simulation: "Simulation", sandbox: "Test" };
const n = (v: number) => v.toLocaleString("en-US");
const bills = (status: string, extra = "") => `/settings/zatca?tab=bills&status=${status}${extra}`;

/** Settings › ZATCA › Monitor (docs/mockups/zatca-monitor.html): alerts, the period's figures, each device's health, ZATCA's common messages. */
export function ZatcaMonitor({ alerts, stats, devices, problems, rangeLabel, allTime = false, trend, queue }: { alerts: MonitorAlert[]; stats: MonitorStats; devices: MonitorDevice[]; problems: MonitorProblem[]; rangeLabel: string; allTime?: boolean; trend: MonitorTrendDay[]; queue: MonitorQueue }) {
  const router = useRouter();
  const tz = useTimeZone();
  const [pending, start] = useTransition();
  const [chain, setChain] = useState<{ device: string; bills: number; ok: boolean; problems: string[] } | null>(null);
  const accepted = stats.reported + stats.cleared + stats.warning;
  const red = alerts.filter((a) => a.tone === "red");

  const sendUnit = (id: number) => start(async () => {
    const r = await zatcaSendUnitAction({ unitId: id });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(r.data.sent ? `Sent ${r.data.sent}: ${r.data.accepted} accepted${r.data.failed ? `, ${r.data.failed} not` : ""}` : "Nothing waiting on this device", r.data.failed ? "error" : undefined);
    router.refresh();
  });
  const signMissing = () => start(async () => { const r = await zatcaSignMissingAction({}); if (r.ok) toast(`Signed ${r.data.signed} of ${r.data.of}`); else toast(r.error.message, "error"); router.refresh(); });
  const retry = () => start(async () => { const r = await zatcaRetryAction({}); if (r.ok) toast(`${r.data.queued} bill(s) queued to send again`); else toast(r.error.message, "error"); router.refresh(); });
  const menu = (d: MonitorDevice) => [
    ...(d.waiting ? [{ label: `Send ${d.waiting} waiting now`, icon: "upload", onClick: () => sendUnit(d.id) }] : []),
    { label: "Bills of this device", icon: "doc", href: bills("all", `&unit=${d.id}`) },
    { label: "Check chain", icon: "check", onClick: () => checkChain(d.id) },
    ...(d.status !== "retired" && !d.pc ? [{ label: "Renew / set up again", icon: "cog", href: "/settings/zatca?tab=devices" }] : []),
  ];
  const cert = (d: MonitorDevice) => (d.certExpiresAt ? (d.certDays! < 0 ? "certificate ran out" : d.certDays! <= 30 ? `certificate: ${d.certDays} days left` : `certificate until ${fmtDate(d.certExpiresAt, tz)}`) : null);
  const checkChain = (id: number) => start(async () => {
    const r = await zatcaChainCheckAction({ unitId: id });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    setChain(r.data);
  });

  return (
    <div className="flex flex-col gap-3">
      {red.length > 0 ? (
        <div className="rounded-lg border border-[#F0C9C9] bg-stop-soft px-3.5 py-2.5 text-[13.5px]">
          <b className="text-stop">{red.length} thing{red.length === 1 ? "" : "s"} need{red.length === 1 ? "s" : ""} attention</b>
          <ul className="mt-1 list-disc pl-5">{red.map((a, i) => <li key={i}>{a.text}{a.href && <> <Link className="text-brand" href={a.href}>{a.link ?? "Open"}</Link></>}</li>)}</ul>
        </div>
      ) : (
        <div className="rounded-lg border border-[#C9DAF7] bg-brand-soft px-3.5 py-2.5 text-[13.5px] text-ink">All good: every signed bill has reached ZATCA and no device is failing.</div>
      )}
      {alerts.filter((a) => a.tone === "blue").map((a, i) => <div key={i} className="rounded-lg border border-line bg-white px-3.5 py-2 text-[13px]">{a.text}{a.href && <> <Link className="text-brand" href={a.href}>{a.link ?? "Open"}</Link></>}</div>)}

      <div className={`grid gap-2 sm:grid-cols-4 xl:grid-cols-7 ${STAT_STRIP}`}>
        <Stat label="Bills signed" value={n(stats.signed)} hint={rangeLabel} href={bills("all")} />
        <Stat label="Accepted by ZATCA" value={n(accepted)} hint={`${n(stats.reported)} reported · ${n(stats.cleared)} cleared`} tone="blue" href={bills("accepted")} />
        <Stat label="Waiting to send" value={n(stats.pending)} hint={stats.oldest_hours != null ? `oldest ${stats.oldest_hours < 1 ? "< 1" : Math.floor(stats.oldest_hours)} h (all dates)` : undefined} href={bills("waiting")} />
        <Stat label="Due within 6 h" value={n(stats.dueSoon)} hint={stats.late ? `${n(stats.late)} past 24 h` : "B2C, 24 h limit"} tone={stats.dueSoon ? "red" : "neutral"} href={bills("waiting", "&kind=simplified")} />
        <Stat label="Rejected" value={n(stats.rejected)} tone={stats.rejected ? "red" : "neutral"} href={bills("rejected")} />
        <Stat label="Accepted with warnings" value={n(stats.warning)} href={bills("warning")} />
        <Stat label="Not signed" value={n(stats.notSigned)} hint="all dates" tone={stats.notSigned ? "red" : "neutral"} href={bills("not_signed")} />
      </div>
      {(stats.notSigned > 0 || stats.pending > 0 || stats.rejected > 0) && (
        <div className="flex flex-wrap gap-2">
          {stats.notSigned > 0 && <Button variant="secondary" onClick={signMissing} disabled={pending}>Sign {n(stats.notSigned)} unsigned bill{stats.notSigned === 1 ? "" : "s"} now</Button>}
          <Button variant="secondary" onClick={retry} disabled={pending}>Queue waiting and rejected bills again</Button>
        </div>
      )}

      <TrendChart days={trend} label={rangeLabel} />

      <Card className="flex flex-col gap-2">
        <h2 id="devices" className="font-bold">Devices (EGS units) <span className="text-[12px] font-normal text-ink-soft">— each signs its own numbered chain of bills</span>
          <Link href="/settings/zatca?tab=devices" className="float-right text-[13px] font-normal text-brand">+ Add device</Link></h2>
        {/* phones: one card per device */}
        <ul className="flex flex-col divide-y divide-line-soft sm:hidden">
          {devices.map((d) => (
            <li key={d.id} className={`flex gap-2 py-2 text-[13px] ${d.health === "failing" ? "-mx-2 rounded bg-stop-soft px-2" : ""}`}>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5"><b>{d.shop ?? "Whole business"}</b><span className="text-ink-soft">· {d.common_name}</span>{d.pc && <Badge tone="blue">{d.pc}</Badge>}
                  {d.status === "retired" ? <Badge>Retired</Badge> : <Badge tone={d.env === "production" ? "blue" : "neutral"}>{MODE[d.env] ?? d.env}</Badge>}</div>
                <div className="mt-0.5 text-[12.5px]"><Health d={d} tz={tz} /></div>
                <div className="mt-1 text-[12px] text-ink-soft">{!allTime && <>{n(d.in_range)} {/^(Today|Yesterday)$/.test(rangeLabel) ? "" : "in "}{rangeLabel.toLowerCase()} · </>}{n(d.icv)} all time
                  {d.waiting > 0 && <> · <Link className="font-semibold text-brand" href={bills("waiting", `&unit=${d.id}`)}>{n(d.waiting)} waiting</Link></>}
                  {d.rejected > 0 && <> · <Link className="font-semibold text-stop" href={bills("rejected", `&unit=${d.id}`)}>{n(d.rejected)} rejected</Link></>}</div>
                {d.sends24 > 0 && <div className="text-[12px] text-ink-soft"><Link24 d={d} /></div>}
                {cert(d) && <div className={`text-[12px] ${d.certDays != null && d.certDays <= 30 ? "font-semibold text-stop" : "text-ink-soft"}`}>{cert(d)}</div>}
              </div>
              <MoreMenu items={menu(d)} />
            </li>
          ))}
          {!devices.length && <li className="py-3 text-[13px] text-ink-soft">No device yet. <Link className="text-brand" href="/settings/zatca?tab=devices">Set one up</Link>.</li>}
        </ul>
        <div className="overflow-x-auto max-sm:hidden">
          <table className="w-full text-[12.5px] [&_td]:px-2 [&_th]:px-2 [&_td:first-child]:pl-0 [&_th:first-child]:pl-0">
            <thead><tr className="text-left text-ink-soft">
              <th className="py-1">Shop</th><th>Device</th><th>Mode</th><th>Connection</th><th>Last 24 h</th>{!allTime && <th className="text-right">{rangeLabel}</th>}<th className="text-right">All time</th>
              <th className="text-right">Waiting</th><th className="text-right">Rejected</th><th>Last bill</th><th>Certificate</th><th />
            </tr></thead>
            <tbody>
              {devices.map((d) => (
                <tr key={d.id} className={`border-t border-line-soft align-top ${d.health === "failing" ? "bg-stop-soft" : ""}`}>
                  <td className="py-1.5 font-medium">{d.shop ?? "Whole business"}</td>
                  <td>{d.common_name}<div className="text-[11.5px] text-ink-soft">{d.serial_number}</div>
                    {d.pc && <div className="text-[11.5px] font-semibold text-brand" title="Signs on this PC; copied here when it syncs">on {d.pc}{d.copiedAt ? <span className="font-normal text-ink-soft"> · copied {fmtDateTime(d.copiedAt, tz)}</span> : null}</div>}</td>
                  <td>{d.status === "retired" ? <Badge>Retired</Badge> : <Badge tone={d.env === "production" ? "blue" : "neutral"}>{MODE[d.env] ?? d.env}</Badge>}</td>
                  <td><Health d={d} tz={tz} /></td>
                  <td className="text-[11.5px]">{d.sends24 ? <Link24 d={d} /> : <span className="text-ink-soft">no sends</span>}</td>
                  {!allTime && <td className="text-right tabular-nums">{n(d.in_range)}</td>}
                  <td className="text-right tabular-nums">{n(d.icv)}</td>
                  <td className="text-right tabular-nums">{d.waiting ? <Link className="font-semibold text-brand" href={bills("waiting", `&unit=${d.id}`)}>{n(d.waiting)}</Link> : 0}</td>
                  <td className="text-right tabular-nums">{d.rejected ? <Link className="font-semibold text-stop" href={bills("rejected", `&unit=${d.id}`)}>{n(d.rejected)}</Link> : 0}</td>
                  <td className="text-[11.5px]">{d.last_doc_no ? <>{d.last_doc_no}<div className="text-ink-soft">{fmtDateTime(d.lastBillAt, tz)}</div></> : "—"}</td>
                  <td className={`text-[11.5px] ${d.certDays != null && d.certDays <= 30 ? "font-semibold text-stop" : ""}`}>{d.certExpiresAt ? (d.certDays! < 0 ? "ran out" : d.certDays! <= 30 ? `${d.certDays} days left` : `until ${fmtDate(d.certExpiresAt, tz)}`) : "—"}</td>
                  <td className="text-right">
                    <MoreMenu items={menu(d)} />
                  </td>
                </tr>
              ))}
              {!devices.length && <tr><td colSpan={allTime ? 11 : 12} className="py-3 text-ink-soft">No device yet. <Link className="text-brand" href="/settings/zatca?tab=devices">Set one up</Link> for the whole business or for each shop.</td></tr>}
            </tbody>
          </table>
        </div>
        {pending && <div className="text-[12px] text-ink-soft">Working…</div>}
      </Card>

      <QueueCard q={queue} tz={tz} />

      {problems.length > 0 && (
        <Card className="flex flex-col gap-2">
          <h2 className="font-bold">What ZATCA said · {rangeLabel}</h2>
          <ul className="flex flex-col divide-y divide-line-soft text-[13px] sm:hidden">{problems.map((p) => (
            <li key={p.code} className="py-2"><b className={p.rejected ? "text-stop" : ""}>{p.code}</b> <span className="text-ink-soft">· {p.bills} bill{p.bills === 1 ? "" : "s"}</span>
              <div className="text-[12px] text-ink-soft">{p.message}</div><div className="mt-0.5 text-[12.5px]">{p.hint ?? "See the bill's details for ZATCA's full message."}</div></li>
          ))}</ul>
          <table className="w-full text-[12.5px] max-sm:hidden [&_td]:px-2 [&_th]:px-2 [&_td:first-child]:pl-0 [&_th:first-child]:pl-0">
            <thead><tr className="text-left text-ink-soft"><th className="py-1">Message</th><th className="text-right">Bills</th><th className="pl-3">What it means / what to do</th></tr></thead>
            <tbody>{problems.map((p) => (
              <tr key={p.code} className="border-t border-line-soft align-top">
                <td className="py-1.5"><b className={p.rejected ? "text-stop" : ""}>{p.code}</b><div className="max-w-[420px] text-[11.5px] text-ink-soft">{p.message}</div></td>
                <td className="text-right tabular-nums">{p.bills}</td>
                <td className="pl-3">{p.hint ?? "See the bill's details for ZATCA's full message."}</td>
              </tr>
            ))}</tbody>
          </table>
        </Card>
      )}

      {chain && (
        <Modal title={`Chain check · ${chain.device}`} onClose={() => setChain(null)}>
          <div className="p-4 text-[13.5px]">
            {chain.ok ? <p><b className="text-brand">All in order.</b> {n(chain.bills)} bill{chain.bills === 1 ? "" : "s"}: counters run 1 to {n(chain.bills)} with no gap, and each bill points to the one before it.</p>
              : <><p className="font-semibold text-stop">The chain has problems — ZATCA can penalise gaps. Keep this list and contact support before setting the device up again.</p><ul className="mt-2 list-disc pl-5">{chain.problems.map((p, i) => <li key={i}>{p}</li>)}</ul></>}
          </div>
        </Modal>
      )}
    </div>
  );
}

function Health({ d, tz }: { d: MonitorDevice; tz: string }) {
  const dot = (c: string) => <span className={`mr-1.5 inline-block h-2 w-2 rounded-full ${c}`} />;
  switch (d.health) {
    case "failing": return <span>{dot("bg-stop")}<b className="text-stop">Failing</b><div className="text-[11.5px] text-ink-soft">{d.down_http ? `HTTP ${d.down_http}` : "unreachable"}{d.down_http === 401 ? " · certificate refused" : ""} · since {fmtDateTime(d.downSince, tz)}</div></span>;
    case "working": return <span>{dot("bg-brand")}Working<div className="text-[11.5px] text-ink-soft">last accepted {fmtDateTime(d.lastOkAt, tz)}</div></span>;
    case "test": return <span>{dot("bg-[#AAB6C8]")}Test only<div className="text-[11.5px] text-ink-soft">bills here are not legal tax invoices</div></span>;
    case "retired": return <span>{dot("bg-[#AAB6C8]")}Replaced<div className="text-[11.5px] text-ink-soft">still has bills to finish</div></span>;
    default: return <span>{dot("bg-[#AAB6C8]")}No bills yet</span>;
  }
}

const secs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/** docs/36 M4: how many sends got an answer from ZATCA in the last 24 h, and how long ZATCA took. */
function Link24({ d }: { d: MonitorDevice }) {
  const pct = d.sends24 ? Math.round((d.ok24 / d.sends24) * 100) : 100;
  return <span><span className={pct < 90 ? "font-semibold text-stop" : ""}>{pct}% of {n(d.sends24)} send{d.sends24 === 1 ? "" : "s"}</span>{d.avgMs != null && <span className="text-ink-soft"> · {secs(d.avgMs)} avg</span>}</span>;
}

const KEYS = [
  { k: "accepted", label: "Accepted", c: "bg-brand", fill: "#0B5FD9" },
  { k: "warning", label: "Warnings", c: "bg-[#7FA8EE]", fill: "#7FA8EE" },
  { k: "rejected", label: "Rejected", c: "bg-stop", fill: "#B42318" },
  { k: "waiting", label: "Waiting", c: "bg-[#C7D2E2]", fill: "#C7D2E2" },
] as const;

/** docs/36 M3: bills signed per day by where they stand now, and ZATCA's answer time. */
function TrendChart({ days, label }: { days: MonitorTrendDay[]; label: string }) {
  if (days.length < 2) return null;
  const max = Math.max(1, ...days.map((d) => d.accepted + d.warning + d.rejected + d.waiting));
  const W = 640, H = 120, gap = 2, bw = Math.max(2, Math.min(28, (W - gap * days.length) / days.length));
  const ms = days.map((d) => d.ms).filter((v): v is number => v != null);
  const avg = ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null;
  const slow = days.reduce<MonitorTrendDay | null>((a, d) => (d.ms != null && (!a || d.ms > (a.ms ?? 0)) ? d : a), null);
  const short = (day: string) => `${Number(day.slice(8))}/${Number(day.slice(5, 7))}`;
  return (
    <Card className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><h2 className="font-bold">Bills per day · {label}</h2>
        {KEYS.map((x) => <span key={x.k} className="flex items-center gap-1 text-[12px] text-ink-soft"><span className={`inline-block h-2.5 w-2.5 rounded-sm ${x.c}`} />{x.label}</span>)}</div>
      <div className="overflow-x-auto">
        <svg viewBox={`0 0 ${Math.max(W, days.length * (bw + gap))} ${H + 16}`} className="h-[136px] min-w-full" role="img" aria-label={`Bills per day, ${label}`}>
          {days.map((d, i) => {
            let y = H;
            const x = i * (bw + gap);
            const total = d.accepted + d.warning + d.rejected + d.waiting;
            return (
              <g key={d.day}><title>{`${d.day}: ${total} bills — ${d.accepted} accepted, ${d.warning} warnings, ${d.rejected} rejected, ${d.waiting} waiting${d.ms != null ? ` · ZATCA ${secs(d.ms)}` : ""}`}</title>
                {KEYS.map((k) => { const v = d[k.k]; if (!v) return null; const h = Math.max(1, (v / max) * (H - 4)); y -= h; return <rect key={k.k} x={x} y={y} width={bw} height={h} fill={k.fill} />; })}
                {(days.length <= 16 || i % Math.ceil(days.length / 12) === 0) && <text x={x + bw / 2} y={H + 12} fontSize="9" textAnchor="middle" fill="#5B6B82">{short(d.day)}</text>}
              </g>
            );
          })}
          <line x1="0" x2={Math.max(W, days.length * (bw + gap))} y1={H} y2={H} stroke="#DCE4F0" />
        </svg>
      </div>
      {avg != null && <div className="text-[12px] text-ink-soft">ZATCA&apos;s answer time: average {secs(avg)}{slow?.ms != null && <> · slowest day {short(slow.day)} at {secs(slow.ms)}</>}</div>}
    </Card>
  );
}

/** docs/36 M5: the bills waiting in the background queue and when the background run last ran. */
function QueueCard({ q, tz }: { q: MonitorQueue; tz: string }) {
  const ago = q.agoMinutes;
  const when = ago == null ? "not yet" : ago < 1 ? "just now" : ago < 120 ? `${ago} min ago` : fmtDateTime(q.lastTick, tz);
  return (
    <Card className="flex flex-col gap-2">
      <h2 id="queue" className="font-bold">Sending queue <span className="text-[12px] font-normal text-ink-soft">— bills are sent in the background, and retried with back-off</span></h2>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[13px] sm:grid-cols-5">
        <div><dt className="text-[11.5px] text-ink-soft">Queued</dt><dd className="tabular-nums">{n(q.queued)}</dd></div>
        <div><dt className="text-[11.5px] text-ink-soft">Oldest waiting</dt><dd>{q.oldestMinutes == null ? "—" : q.oldestMinutes < 60 ? `${q.oldestMinutes} min` : `${Math.floor(q.oldestMinutes / 60)} h`}</dd></div>
        <div><dt className="text-[11.5px] text-ink-soft">Stuck (running &gt; 10 min)</dt><dd className={q.stuck ? "font-semibold text-stop" : ""}>{n(q.stuck)}</dd></div>
        <div><dt className="text-[11.5px] text-ink-soft">Given up (7 days)</dt><dd className={q.failed7 ? "font-semibold text-stop" : ""}>{n(q.failed7)}</dd></div>
        <div><dt className="text-[11.5px] text-ink-soft">Background run</dt><dd className={q.stale ? "font-semibold text-stop" : ""}>last ran {when}</dd></div>
      </dl>
      {/* docs/36 §7: B2C bills held for the business's send times — not late, not counted as waiting above */}
      {q.scheduled > 0 && <div className="text-[12.5px]"><b>{n(q.scheduled)}</b> B2C bill{q.scheduled === 1 ? "" : "s"} waiting for the set send time — next at <b>{fmtDateTime(q.nextAt, tz)}</b>. <Link className="text-brand" href="/settings/zatca?tab=seller#send-times">Change the times</Link></div>}
    </Card>
  );
}
