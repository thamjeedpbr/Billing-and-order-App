import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { Badge, Card, PageHeader } from "@/components/ui";
import { isDesktop } from "@/lib/runtime";
import { getDb } from "@/lib/db/client";
import { nodeOf } from "@/lib/sync/node";
import { syncLabel, syncReport, type DayCount } from "@/lib/sync/report";
import { displayTimeZone, fmtDateTime } from "@/lib/format";
import { RetryHeld, SyncNow } from "./SyncActions";

/**
 * Settings › Sync (desktop app only, docs/18 §7i): is everything made on this PC on the website yet? What is waiting to
 * go up, what was sent and received in the last 7 days, what came in but is held back (and what for), and what was
 * refused. Read from this PC's own database — it works offline too.
 */
export const dynamic = "force-dynamic";

const TYPE: Record<string, string> = { sale: "Bill", sale_return: "Return", quotation: "Quotation", sales_order: "Order", purchase: "Purchase", purchase_return: "Purchase return", expense: "Expense", stock_adjustment: "Stock adjustment", stock_transfer: "Stock transfer", opening_stock: "Opening stock", production: "Production" };

function Days({ rows, empty }: { rows: DayCount[]; empty: string }) {
  if (!rows.length) return <p className="text-[12.5px] text-ink-soft">{empty}</p>;
  const days = [...new Set(rows.map((r) => r.day))];
  return (
    <table className="dt">
      <thead><tr><th>Day</th><th>What</th><th className="num">Records</th></tr></thead>
      <tbody>{days.map((d) => rows.filter((r) => r.day === d).map((r, i) => (
        <tr key={`${d}:${r.tbl}`}><td>{i === 0 ? d : ""}</td><td>{syncLabel(r.tbl)}</td><td className="num">{r.n}</td></tr>
      )))}</tbody>
    </table>
  );
}

export default async function SyncPage() {
  await requirePermission("settings.business");
  if (!isDesktop()) notFound();
  const sql = (await getDb()).$client;
  const tz = displayTimeZone();
  const [r, node] = await Promise.all([syncReport(sql, tz), nodeOf(sql)]);
  const last = r.status;
  const on = !!last || r.downloaded;
  const tone = !on ? "neutral" : !last?.ok ? "amber" : r.toSendTotal || r.heldTotal || r.refused.length ? "amber" : "green";
  const word = !on ? "Not syncing" : !last?.ok ? "Problem" : !r.downloaded ? "Downloading" : r.toSendTotal ? "Sending" : r.heldTotal ? "Some held back" : "All synced";

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-3">
      <PageHeader title="Sync" subtitle="What this PC has sent to the website, what it received, and what is still waiting" />

      <Card className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-bold">Status</h2><Badge tone={tone}>{word}</Badge>
          {node && node !== "L" && <span className="text-[12px] text-ink-soft">this PC&apos;s bill series <span className="font-mono font-semibold">{node}</span></span>}
          <div className="ml-auto"><SyncNow /></div>
        </div>
        {!on ? (
          <p className="text-[13px] text-ink-soft">This PC doesn&apos;t sync with the website: it keeps the business on its own (setup A), or cloud sync isn&apos;t switched on for the business yet.</p>
        ) : last ? (
          <p className="text-[13px]">
            Last run {fmtDateTime(last.at)} — <b>{last.pushed}</b> sent, <b>{last.pulled}</b> received{last.more ? ", more to come" : ""}.
            {last.error && <span className="mt-1 block text-stop">{last.error}</span>}
          </p>
        ) : null}
        <p className="text-[11.5px] text-ink-soft">Bills are always saved on this PC first. With internet, they go up within seconds; without, they wait here and go up by themselves when it&apos;s back.</p>
      </Card>

      {on && (
        <Card className="flex flex-col gap-2">
          <div className="flex items-center gap-2"><h2 className="font-bold">Waiting to send</h2><Badge tone={r.toSendTotal ? "amber" : "green"}>{r.toSendTotal ? `${r.toSendTotal} records` : "nothing"}</Badge></div>
          {r.toSendTotal === 0 ? <p className="text-[12.5px] text-ink-soft">Everything made on this PC is on the website.</p> : (
            <>
              <p className="text-[12.5px] text-ink-soft">{r.toSend.map((c) => `${syncLabel(c.tbl)}: ${c.n}`).join(" · ")}</p>
              {r.unsentDocs.length > 0 && (
                <table className="dt">
                  <thead><tr><th>Date</th><th>What</th><th>No.</th><th className="num">Amount</th></tr></thead>
                  <tbody>{r.unsentDocs.map((d) => <tr key={d.id}><td>{fmtDateTime(d.docDate)}</td><td>{TYPE[d.type] ?? d.type}</td><td className="font-mono">{d.docNo ?? "—"}</td><td className="num">{Number(d.total).toFixed(2)}</td></tr>)}</tbody>
                </table>
              )}
              {r.heldByOpenWork > 0 && (
                <div className="rounded-md bg-stop-soft px-3 py-2 text-[12.5px] text-stop">
                  {r.heldByOpenWork} change{r.heldByOpenWork === 1 ? " is" : "s are"} held back by a task on this PC that hasn&apos;t finished.
                  {r.blockers.length > 0 && <> Running since {r.blockers.map((b) => `${fmtDateTime(b.since)}${b.app ? ` (${b.app})` : ""}`).join(", ")}.</>} If it stays like this, close the app (File › Force stop and quit) and open it again.
                </div>
              )}
            </>
          )}
        </Card>
      )}

      {on && (r.heldTotal > 0 || r.refused.length > 0 || r.reviewsOpen > 0) && (
        <Card className="flex flex-col gap-2">
          <h2 className="font-bold">Held back or refused</h2>
          {r.heldTotal > 0 && (
            <>
              <div className="flex items-center gap-2">
                <p className="text-[12.5px]"><b>{r.heldTotal}</b> record{r.heldTotal === 1 ? "" : "s"} came in but wait for something this PC doesn&apos;t have yet — usually it arrives with the next download.</p>
                <div className="ml-auto"><RetryHeld /></div>
              </div>
              <table className="dt">
                <thead><tr><th>What</th><th>Name / no.</th><th>Waits for</th><th>Since</th></tr></thead>
                <tbody>{r.held.map((h) => <tr key={`${h.tbl}:${h.uid}`}><td>{syncLabel(h.tbl)}</td><td>{h.what ?? "—"}</td><td>{h.waitsFor.join(", ") || "—"}</td><td>{fmtDateTime(h.receivedAt)}</td></tr>)}</tbody>
              </table>
            </>
          )}
          {r.refused.length > 0 && (
            <>
              <p className="text-[12.5px]"><b>{r.refused.length}</b> record{r.refused.length === 1 ? " was" : "s were"} refused here:</p>
              <table className="dt">
                <thead><tr><th>When</th><th>What</th><th>Why</th></tr></thead>
                <tbody>{r.refused.map((c) => <tr key={c.id}><td>{fmtDateTime(c.at)}</td><td>{syncLabel(c.tbl)}</td><td className="text-[12px]">{c.error}</td></tr>)}</tbody>
              </table>
            </>
          )}
          {r.reviewsOpen > 0 && <p className="text-[12.5px]"><b>{r.reviewsOpen}</b> change{r.reviewsOpen === 1 ? "" : "s"} made on two places at once need a decision: <Link href="/settings/conflicts" className="text-accent underline">Settings › Conflicts</Link>.</p>}
        </Card>
      )}

      {on && (
        <div className="grid gap-3 md:grid-cols-2">
          <Card className="flex flex-col gap-2"><h2 className="font-bold">Sent to the website <span className="text-[12px] font-normal text-ink-soft">last 7 days</span></h2><Days rows={r.sent} empty="Nothing sent in the last 7 days." /></Card>
          <Card className="flex flex-col gap-2"><h2 className="font-bold">Received from the website <span className="text-[12px] font-normal text-ink-soft">last 7 days</span></h2><Days rows={r.received} empty="Nothing received in the last 7 days." /></Card>
        </div>
      )}
    </div>
  );
}
