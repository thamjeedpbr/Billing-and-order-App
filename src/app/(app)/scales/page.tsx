import Link from "next/link";
import { can, requirePermission } from "@/lib/auth/session";
import { scalesOverview } from "@/lib/services/scales";
import { Badge, Card, EmptyState, LinkButton, PageHeader, Stat, STAT_STRIP } from "@/components/ui";
import { ScalesTabs } from "@/components/scales/ScalesTabs";
import { ScaleActions, SendAllButton } from "@/components/scales/ScaleButtons";
import { JobRow } from "@/components/scales/JobRow";
import { CONNECTIONS } from "@/lib/scales/types";
import { fmtDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

/** docs/35 — Weighing scales overview: every scale, what it is waiting for, and a send / test / file per scale. */
export default async function ScalesOverviewPage() {
  const session = await requirePermission("scales.view");
  const o = await scalesOverview(session);
  const canSend = can(session, "scales.send"), canManage = can(session, "scales.manage");
  const waiting = o.cards.filter((c) => c.device.isActive && c.device.connection !== "file" && (c.changed || c.removed)).length;
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Weighing scales" subtitle="Fresh items on the label scales: codes, prices, sending"
        actions={<>{canSend && <LinkButton href="/scales/export?preset=csv" prefetch={false}>Download all items (CSV)</LinkButton>}{canSend && <SendAllButton count={waiting} />}</>}
        tabs={<ScalesTabs value="overview" canManage={canManage} />} />
      <div className={`grid grid-cols-2 gap-2 md:grid-cols-4 ${STAT_STRIP}`}>
        <Stat label="Items on the scales" value={o.itemCount} href="/scales/items" />
        <Stat label="Need a scale code" value={o.missing.length} tone={o.missing.length ? "amber" : "neutral"} href="/scales/items?show=missing" hint={o.missing.length ? "Can't go to a scale yet" : undefined} />
        <Stat label="Price is 0" value={o.zeroPrice} tone={o.zeroPrice ? "red" : "neutral"} href="/scales/items" />
        <Stat label="Scales waiting for changes" value={waiting} tone={waiting ? "amber" : "green"} />
      </div>

      {o.cards.length === 0 ? (
        <EmptyState title="No scales yet" hint="Add each label scale: where it is, and how items reach it — an export file, a folder on the shop PC, or straight over the network."
          action={canManage ? <LinkButton variant="primary" href="/scales/devices/new">Add a scale</LinkButton> : undefined} />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {o.cards.map(({ device: d, count, changed, removed, neverSent }) => (
            <Card key={d.id} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-[15px] font-bold">{d.name}{d.section && <span className="ml-1.5 font-normal text-ink-soft">· {d.section}</span>}</h2>
                  <p className="text-[12.5px] text-ink-soft">{d.location} · {CONNECTIONS[d.connection].label}{d.connection === "tcp" && ` · ${d.ipAddress}:${d.port}`}{d.connection === "folder" && ` · ${d.folderPath}`}{[d.brand, d.model].filter(Boolean).length ? ` · ${[d.brand, d.model].filter(Boolean).join(" ")}` : ""}</p>
                </div>
                <div className="flex flex-wrap gap-1">
                  {!d.isActive && <Badge>Switched off</Badge>}
                  {d.lastStatus === "sent" && <Badge tone="green">Sent {d.lastSentAt ? fmtDateTime(d.lastSentAt) : ""}</Badge>}
                  {d.lastStatus === "tested" && <Badge tone="green">Connection OK</Badge>}
                  {(d.lastStatus === "failed" || d.lastStatus === "test_failed") && <Badge tone="red">{d.lastStatus === "failed" ? "Last send failed" : "Test failed"}</Badge>}
                </div>
              </div>
              <p className="text-[13px]">
                <b>{count}</b> item{count === 1 ? "" : "s"} for this scale
                {d.connection !== "file" && (neverSent ? <> · <span className="text-amber-700">never sent</span></> : changed || removed ? <> · <span className="font-semibold text-amber-700">{changed ? `${changed} changed` : ""}{changed && removed ? ", " : ""}{removed ? `${removed} taken off` : ""}</span> since the last send</> : <> · <span className="text-green-700">up to date</span></>)}
              </p>
              {d.lastError && (d.lastStatus === "failed" || d.lastStatus === "test_failed") && <p className="rounded border border-red-200 bg-red-50 px-2 py-1 text-[12.5px] text-red-800">{d.lastError}</p>}
              <ScaleActions id={d.id} connection={d.connection} changed={neverSent ? count : changed} canSend={canSend} canManage={canManage} />
            </Card>
          ))}
        </div>
      )}

      {o.jobs.length > 0 && (
        <div className="overflow-x-auto rounded-[10px] border border-line bg-white">
          <div className="flex items-center justify-between px-3 py-2"><h2 className="text-[14px] font-semibold">Recent sends</h2><Link href="/scales/log" className="text-[13px] text-accent">Whole log</Link></div>
          <table className="dt">
            <thead><tr><th>When</th><th>Scale</th><th>What</th><th>Result</th><th /></tr></thead>
            <tbody>{o.jobs.map((j) => <JobRow key={j.id} j={j} canSend={canSend} />)}</tbody>
          </table>
        </div>
      )}

      <Card>
        <h2 className="mb-1 text-[14px] font-semibold">How it works</h2>
        <ol className="ml-4 list-decimal text-[13px] text-ink-soft">
          <li><b className="text-ink">Scale items:</b> tick the fresh items that are weighed on the label scales. Each gets a scale code (PLU) — staff press that code on the scale.</li>
          <li><b className="text-ink">Scales &amp; connections:</b> add each scale and how items reach it: download a file for the scale&apos;s software, let the shop PC drop it into the software&apos;s folder, or send straight to the scale&apos;s IP address.</li>
          <li><b className="text-ink">Settings:</b> the barcode pattern the scale prints (e.g. 21 + 5-digit code + weight) — the counter reads those labels and bills the exact weight at today&apos;s price.</li>
          <li>When a price changes, the scale shows up here as waiting; <b className="text-ink">Send changes</b> puts the new prices on it (or switch on automatic sending in Settings).</li>
        </ol>
        <p className="mt-1 text-[12.5px] text-ink-soft">Folder and network sending go through the shop PC: the desktop app on that PC (with a print-agent key for this shop from Settings › Printers, when it works with the website).</p>
      </Card>
    </div>
  );
}
