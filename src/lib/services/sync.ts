import "server-only";
import { notifyScreens } from "@/lib/live";
import { eq } from "drizzle-orm";
import { getControlDb, getDb } from "@/lib/db/client";
import { tenantById, withBusiness } from "@/lib/db/tenant";
import { AppError } from "@/lib/errors";
import { apply, assetsBought, jobsWithRef, transfersWithReason, collect, logPosition, snapshot, SNAP_START, START, wholeTables, type Change, type Cursor, type SnapPos } from "@/lib/sync/engine";
import { applyLinks, linkPage, linksOk, type LinkRow } from "@/lib/sync/links";
import { REPAIR_ISSUE_TABLES, QR_MENU_TABLES, REPAIR_LAYOUT_TABLES, REPAIR_PRICE_TABLES } from "@/lib/sync/node";
import { deviceForSync, recordSyncReport } from "./licensing";
import * as s from "@/lib/db/schema";
import { countRecords, countsWanted, type PcCheck, type PcReport } from "@/lib/sync/pc-check";
import { differences } from "@/lib/platform/offline-check";
import { offlineMoveOf } from "./offline-move-state";
import { notifySync, syncLive } from "@/lib/sync/notify";
import { isBehind, PEER_DAYS, prunedUpTo } from "@/lib/sync/prune";
import { readMeta } from "@/lib/sync/meta";

/**
 * The website's side of cloud sync (docs/18 §B3b), called by a PC with its device token (/api/sync/pull, /push):
 * the PC's business database is found from the device, never from the request. A PC downloads a full copy once
 * (pull with `snap`), then the changes after it; it uploads what it made. Every change it sends is recorded as coming
 * from its node (S1, S2…), so it is never sent back to it.
 */
const PAGE = 1000;
/** Uploads are applied row by row (each checked inside the business), so they come in smaller pages. */
export const PUSH_PAGE = 300;

/**
 * A company on its way back online (docs/40 §6): only the PC chosen for it may sync, and only with data of its own — an
 * empty PC would download the old copy, and the two would then agree without anything made since.
 */
async function returningFor(device: { id: number; businessId: number }, snap = false) {
  const m = await offlineMoveOf(device.businessId);
  if (m?.state !== "returning") return null;
  if (m.returnDeviceId !== device.id) throw new AppError("Another PC is bringing this business back online. This PC can't sync now.");
  if (snap) throw new AppError("This PC has no data of this business. Restore the shop PC's latest backup on it first.");
  if (!m.returnFrom) throw new AppError("The website is getting ready. This PC tries again by itself.");
  return m;
}

/**
 * A PC's row in sync_peers. Node codes are per business (every company has its own "S1"), and one database can hold
 * many businesses, so the key carries the business.
 */
const peerKey = (businessId: number, node: string) => `${businessId}:${node}`;

async function businessSql(businessId: number) {
  const t = await tenantById(businessId);
  if (t?.kind === "offline") throw new AppError("This business is set up offline-only — it has no cloud database to sync with");
  return withBusiness(businessId, async () => (await getDb()).$client, { moving: true }); // its PCs sync to the end of a move
}

export type PullRequest = { snap?: SnapPos; cursor?: Cursor; refresh?: "businesses" | "assets" | "depreciation" | "repair_prices" | "repair_issues" | "repair_layouts" | "shops" | "links" | "repair_refs" | "shop_accounts" | "qr_menu" | "transfer_reasons" | "repair_claims" | "money_days" };
export async function syncPull(token: string, req: PullRequest) {
  const { device } = await deviceForSync(token);
  const back = await returningFor(device, !!req.snap && !req.refresh);
  const sql = await businessSql(device.businessId);
  const bid = device.businessId;
  // the business row alone, as it is now: a PC downloaded before a field travelled (country_id) takes it again
  if (req.refresh === "businesses") {
    const meta = await readMeta(sql);
    const page = await snapshot(sql, bid, SNAP_START, 10, { ...meta, order: ["businesses"] });
    return { node: device.nodeCode!, business: bid, changes: page.changes, refresh: "businesses" };
  }
  // the assets bought: a PC on a version before 0106 took them without their asset ledger
  if (req.refresh === "assets") return { node: device.nodeCode!, business: bid, changes: await assetsBought(sql, bid, device.nodeCode!), refresh: "assets" };
  // the Fixed assets list and its depreciation: a PC on a version before 0108 had no tables for them
  if (req.refresh === "depreciation") return { node: device.nodeCode!, business: bid, changes: await wholeTables(sql, bid, ["fixed_assets", "depreciation_entries"]), refresh: "depreciation" };
  // the repair price list, page by page: a PC on a version before 0110 had no tables for it
  if (req.refresh === "repair_prices") {
    const meta = await readMeta(sql);
    const page = await snapshot(sql, bid, req.snap ?? SNAP_START, PAGE, { ...meta, order: meta.order.filter((t) => REPAIR_PRICE_TABLES.includes(t)) });
    return { node: device.nodeCode!, business: bid, changes: page.changes, snap: page.next, refresh: "repair_prices" };
  }
  // the items and default charges of the repair issues: a PC on a version before 0111 dropped them
  if (req.refresh === "repair_issues") return { node: device.nodeCode!, business: bid, changes: await wholeTables(sql, bid, REPAIR_ISSUE_TABLES), refresh: "repair_issues" };
  // the job cards and stickers the shop arranged: a PC on a version before 0112 had no tables for them
  if (req.refresh === "repair_layouts") return { node: device.nodeCode!, business: bid, changes: await wholeTables(sql, bid, REPAIR_LAYOUT_TABLES), refresh: "repair_layouts" };
  // the shops, with whether Super admin turned each off: a PC on a version before 0113 dropped that
  if (req.refresh === "shops") return { node: device.nodeCode!, business: bid, changes: await wholeTables(sql, bid, ["locations"]), refresh: "shops" };
  // the shops with their own payment accounts: a PC on a version before that kept the website's ids in them
  if (req.refresh === "shop_accounts") return { node: device.nodeCode!, business: bid, changes: await wholeTables(sql, bid, ["locations"]), refresh: "shop_accounts" };
  // the jobs with another company's job number: a PC on a version before 0116 dropped it
  if (req.refresh === "repair_refs") return { node: device.nodeCode!, business: bid, changes: await jobsWithRef(sql, bid, device.nodeCode!), refresh: "repair_refs" };
  // the QR menu, for a PC that had no tables for it yet (client.ts REFRESH 11)
  if (req.refresh === "qr_menu") return { node: device.nodeCode!, business: bid, changes: await wholeTables(sql, bid, QR_MENU_TABLES), refresh: "qr_menu" };
  // tables and columns a PC not updated yet has no place for (client.ts REFRESH 12, 13 and 14)
  if (req.refresh === "transfer_reasons") return { node: device.nodeCode!, business: bid, changes: await transfersWithReason(sql, bid, device.nodeCode!), refresh: "transfer_reasons" };
  if (req.refresh === "repair_claims") return { node: device.nodeCode!, business: bid, changes: await wholeTables(sql, bid, ["repair_warranty_claims"]), refresh: "repair_claims" };
  if (req.refresh === "money_days") return { node: device.nodeCode!, business: bid, changes: await wholeTables(sql, bid, ["money_days"]), refresh: "money_days" };
  // what the website's rows point at, page by page: a PC on a version before links.ts has the website's own ids there
  if (req.refresh === "links") {
    const page = await linkPage(sql, bid, device.nodeCode!, req.snap ?? SNAP_START);
    return { node: device.nodeCode!, business: bid, changes: [], links: page.links, snap: page.next, refresh: "links" };
  }
  // the PCs whose links are right here (read before the changes: theirs are among them)
  const ok = await linksOk(sql, bid);
  if (req.snap) {
    // the log position is taken before the first page: whatever changes during the copy comes in the changes after it
    const start = req.snap.i === 0 && req.snap.after === SNAP_START.after ? await logPosition(sql) : undefined;
    const page = await snapshot(sql, bid, req.snap, PAGE);
    // the PC reads from `start` once the copy is done: hold the log from there (lib/sync/prune.ts), however long it takes
    if (start) await sql`insert into sync_peers (node, x, s) values (${peerKey(bid, device.nodeCode!)}, ${start.x}, ${start.s})
      on conflict (node) do update set x = excluded.x, s = excluded.s, at = now()`;
    return { node: device.nodeCode!, business: bid, changes: page.changes, snap: page.next, start, linksOk: ok };
  }
  const node = device.nodeCode!;
  // back after a time offline: the website was closed all along, so a PC that had read up to the closing missed nothing,
  // even if the log was trimmed since. It goes on from here; what the platform noted on the business row meanwhile is
  // skipped, because the PC's own settings are the newer ones.
  if (back?.readAt && back.returnFrom && !isBehind(req.cursor ?? START, back.readAt) && isBehind(req.cursor ?? START, back.returnFrom)) {
    await sql`insert into sync_peers (node, x, s) values (${peerKey(bid, node)}, ${back.returnFrom.x}, ${back.returnFrom.s})
      on conflict (node) do update set x = excluded.x, s = excluded.s, at = now()`;
    return { node, business: bid, changes: [], cursor: back.returnFrom, more: true, live: await syncLive(bid) };
  }
  // not heard from for so long that the changes after its cursor were trimmed: say so, never skip them silently. It
  // gets nothing more from here; its own uploads still go up.
  if (isBehind(req.cursor ?? { x: "0", s: "0" }, await prunedUpTo(sql))) {
    return { node, business: bid, changes: [], cursor: req.cursor ?? { x: "0", s: "0" }, more: false, live: null,
      behind: `This PC was not synced for more than ${PEER_DAYS} days and has missed changes from the website. Its own bills still upload — ask us to set this PC up again so it catches up.` };
  }
  const page = await collect(sql, bid, req.cursor ?? { x: "0", s: "0" }, (origin) => origin !== node, PAGE);
  // how far this PC has read: an edit it sends later of a row changed after this was made apart (sync_reviews)
  await sql`insert into sync_peers (node, x, s) values (${peerKey(bid, node)}, ${page.next.x}, ${page.next.s})
    on conflict (node) do update set x = excluded.x, s = excluded.s, at = now()`;
  // where to listen for "something changed" (near-instant sync); null when the site has no Realtime configured
  // `business`: the website's number of this business — the PC starts its customer links with it (lib/sync/link-business.ts)
  return { node, business: bid, changes: page.changes, cursor: page.next, more: page.more, live: await syncLive(bid), linksOk: ok };
}

/** `links`: what the PC's own rows point at, once after it updates (lib/sync/links.ts); `linksDone` = its last page. */
export async function syncPush(token: string, changes: Change[], links?: LinkRow[], linksDone = false) {
  const { device, canWrite } = await deviceForSync(token);
  if (!canWrite) throw new AppError("The plan has ended — this PC can't upload until it is renewed");
  await returningFor(device);
  if (changes.length > PUSH_PAGE) throw new AppError(`Send at most ${PUSH_PAGE} changes at a time`);
  const sql = await businessSql(device.businessId);
  if (links) {
    const { changed } = await applyLinks(sql, device.nodeCode!, links, device.businessId, linksDone);
    if (changed) await notifySync(device.businessId);
    if (!changes.length) return { applied: 0, waiting: 0, conflicts: 0, links: true };
  }
  const [peer] = await sql<{ x: string; s: string }[]>`select x, s from sync_peers where node = ${peerKey(device.businessId, device.nodeCode!)}`;
  const r = await apply(sql, device.nodeCode!, changes, device.businessId, { seen: peer });
  // the company's other PCs pull this at once (this PC hears it too; its pull then simply finds nothing new)
  if (r.applied) {
    await notifySync(device.businessId);
    // an order taken or accepted on the PC: the website's screens show it, and stop ringing
    if (changes.some((c) => c.t === "documents")) void withBusiness(device.businessId, () => notifyScreens(device.businessId, ["orders"]));
    // an order accepted on the PC: its guest hears it now (docs/41 §8)
    void import("./push").then((m) => m.tellOrders(device.businessId)).catch((e) => console.error("push", e instanceof Error ? e.message : e));
    // a repair job given out or ready on the PC: the technician's phone hears it (modules/repair.md §Phone alerts)
    if (changes.some((c) => c.t === "repair_status_events")) void import("./push").then((m) => m.tellRepairs(device.businessId)).catch((e) => console.error("push", e instanceof Error ? e.message : e));
  }
  return { applied: r.applied, waiting: r.waiting, conflicts: r.conflicts, ...(links ? { links: true } : {}) };
}

/**
 * The end of a PC's sync run: what waits there, and its fuller report for Super admin › Move to offline (docs/40 §4.3).
 * When the PC sends its counts, this business's records are counted here at the same moment and both are kept. `count`
 * asks a PC for them: only after the super admin pressed Check, because counting reads whole tables.
 */
export async function syncReported(token: string, report: { pending: boolean; hub: boolean; detail?: PcReport }) {
  const { device } = await recordSyncReport(token, report);
  if (!report.detail) return { count: false };
  const { counts, ...now } = report.detail;
  const kept: PcCheck = { ...now, counted: device.syncDetail?.counted };
  if (counts && !report.pending) kept.counted = { at: new Date().toISOString(), pc: counts, web: await countRecords(await businessSql(device.businessId), device.businessId) };
  await (await getControlDb()).update(s.devices).set({ syncDetail: kept }).where(eq(s.devices.id, device.id));
  if (countsWanted(device.checkWantedAt, kept)) return { count: true };
  // a bill made during the count makes the two differ: while the business is moving, count again in the next run
  // instead of waiting for someone to press Check now
  return { count: differences(kept).length > 0 && ["closing", "returning"].includes((await offlineMoveOf(device.businessId))?.state ?? "") };
}
