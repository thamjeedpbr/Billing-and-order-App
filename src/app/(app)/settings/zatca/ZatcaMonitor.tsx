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
};
export type MonitorStats = { signed: number; reported: number; cleared: number; warning: number; pending: number; rejected: number; oldest_hours: number | null; notSigned: number };
export type MonitorAlert = { tone: "red" | "blue"; text: string; href?: string; link?: string };
export type MonitorProblem = { code: string; message: string; bills: number; rejected: boolean; hint: string | null };

const MODE: Record<string, string> = { production: "Live", simulation: "Simulation", sandbox: "Test" };
const n = (v: number) => v.toLocaleString("en-US");
const bills = (status: string, extra = "") => `/settings/zatca?tab=bills&status=${status}${extra}`;

/** Settings › ZATCA › Monitor (docs/mockups/zatca-monitor.html): alerts, the period's figures, each device's health, ZATCA's common messages. */
export function ZatcaMonitor({ alerts, stats, devices, problems, rangeLabel }: { alerts: MonitorAlert[]; stats: MonitorStats; devices: MonitorDevice[]; problems: MonitorProblem[]; rangeLabel: string }) {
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

      <div className={`grid gap-2 sm:grid-cols-3 xl:grid-cols-6 ${STAT_STRIP}`}>
        <Stat label="Bills signed" value={n(stats.signed)} hint={rangeLabel} href={bills("all")} />
        <Stat label="Accepted by ZATCA" value={n(accepted)} hint={`${n(stats.reported)} reported · ${n(stats.cleared)} cleared`} tone="blue" href={bills("accepted")} />
        <Stat label="Waiting to send" value={n(stats.pending)} hint={stats.oldest_hours != null ? `oldest ${stats.oldest_hours < 1 ? "< 1" : Math.floor(stats.oldest_hours)} h (all dates)` : undefined} href={bills("waiting")} />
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

      <Card className="flex flex-col gap-2">
        <h2 id="devices" className="font-bold">Devices (EGS units) <span className="text-[12px] font-normal text-ink-soft">— each signs its own numbered chain of bills</span>
          <Link href="/settings/zatca?tab=devices" className="float-right text-[13px] font-normal text-brand">+ Add device</Link></h2>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] [&_td]:px-2 [&_th]:px-2 [&_td:first-child]:pl-0 [&_th:first-child]:pl-0">
            <thead><tr className="text-left text-ink-soft">
              <th className="py-1">Shop</th><th>Device</th><th>Mode</th><th>Connection</th><th className="text-right">{rangeLabel}</th><th className="text-right">All time</th>
              <th className="text-right">Waiting</th><th className="text-right">Rejected</th><th>Last bill</th><th>Certificate</th><th />
            </tr></thead>
            <tbody>
              {devices.map((d) => (
                <tr key={d.id} className={`border-t border-line-soft align-top ${d.health === "failing" ? "bg-stop-soft" : ""}`}>
                  <td className="py-1.5 font-medium">{d.shop ?? "Whole business"}</td>
                  <td>{d.common_name}<div className="text-[11.5px] text-ink-soft">{d.serial_number}</div></td>
                  <td>{d.status === "retired" ? <Badge>Retired</Badge> : <Badge tone={d.env === "production" ? "blue" : "neutral"}>{MODE[d.env] ?? d.env}</Badge>}</td>
                  <td><Health d={d} tz={tz} /></td>
                  <td className="text-right tabular-nums">{n(d.in_range)}</td>
                  <td className="text-right tabular-nums">{n(d.icv)}</td>
                  <td className="text-right tabular-nums">{d.waiting ? <Link className="font-semibold text-brand" href={bills("waiting", `&unit=${d.id}`)}>{n(d.waiting)}</Link> : 0}</td>
                  <td className="text-right tabular-nums">{d.rejected ? <Link className="font-semibold text-stop" href={bills("rejected", `&unit=${d.id}`)}>{n(d.rejected)}</Link> : 0}</td>
                  <td className="text-[11.5px]">{d.last_doc_no ? <>{d.last_doc_no}<div className="text-ink-soft">{fmtDateTime(d.lastBillAt, tz)}</div></> : "—"}</td>
                  <td className={`text-[11.5px] ${d.certDays != null && d.certDays <= 30 ? "font-semibold text-stop" : ""}`}>{d.certExpiresAt ? (d.certDays! < 0 ? "ran out" : d.certDays! <= 30 ? `${d.certDays} days left` : `until ${fmtDate(d.certExpiresAt, tz)}`) : "—"}</td>
                  <td className="text-right">
                    <MoreMenu items={[
                      ...(d.waiting ? [{ label: `Send ${d.waiting} waiting now`, icon: "upload", onClick: () => sendUnit(d.id) }] : []),
                      { label: "Bills of this device", icon: "doc", href: bills("all", `&unit=${d.id}`) },
                      { label: "Check chain", icon: "check", onClick: () => checkChain(d.id) },
                      ...(d.status !== "retired" ? [{ label: "Renew / set up again", icon: "cog", href: "/settings/zatca?tab=devices" }] : []),
                    ]} />
                  </td>
                </tr>
              ))}
              {!devices.length && <tr><td colSpan={11} className="py-3 text-ink-soft">No device yet. <Link className="text-brand" href="/settings/zatca?tab=devices">Set one up</Link> for the whole business or for each shop.</td></tr>}
            </tbody>
          </table>
        </div>
        {pending && <div className="text-[12px] text-ink-soft">Working…</div>}
      </Card>

      {problems.length > 0 && (
        <Card className="flex flex-col gap-2">
          <h2 className="font-bold">What ZATCA said · {rangeLabel}</h2>
          <table className="w-full text-[12.5px] [&_td]:px-2 [&_th]:px-2 [&_td:first-child]:pl-0 [&_th:first-child]:pl-0">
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
