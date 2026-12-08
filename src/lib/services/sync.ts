import "server-only";
import { getDb } from "@/lib/db/client";
import { tenantById, withBusiness } from "@/lib/db/tenant";
import { AppError } from "@/lib/errors";
import { apply, collect, logPosition, snapshot, SNAP_START, type Change, type Cursor, type SnapPos } from "@/lib/sync/engine";
import { deviceForSync } from "./licensing";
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
 * A PC's row in sync_peers. Node codes are per business (every company has its own "S1"), and one database can hold
 * many businesses, so the key carries the business.
 */
const peerKey = (businessId: number, node: string) => `${businessId}:${node}`;

async function businessSql(businessId: number) {
  const t = await tenantById(businessId);
  if (t?.kind === "offline") throw new AppError("This business is set up offline-only — it has no cloud database to sync with");
  return withBusiness(businessId, async () => (await getDb()).$client);
}

export type PullRequest = { snap?: SnapPos; cursor?: Cursor; refresh?: "businesses" };
export async function syncPull(token: string, req: PullRequest) {
  const { device } = await deviceForSync(token);
  const sql = await businessSql(device.businessId);
  const bid = device.businessId;
  // the business row alone, as it is now: a PC downloaded before a field travelled (country_id) takes it again
  if (req.refresh === "businesses") {
    const meta = await readMeta(sql);
    const page = await snapshot(sql, bid, SNAP_START, 10, { ...meta, order: ["businesses"] });
    return { node: device.nodeCode!, business: bid, changes: page.changes, refresh: "businesses" };
  }
  if (req.snap) {
    // the log position is taken before the first page: whatever changes during the copy comes in the changes after it
    const start = req.snap.i === 0 && req.snap.after === SNAP_START.after ? await logPosition(sql) : undefined;
    const page = await snapshot(sql, bid, req.snap, PAGE);
    // the PC reads from `start` once the copy is done: hold the log from there (lib/sync/prune.ts), however long it takes
    if (start) await sql`insert into sync_peers (node, x, s) values (${peerKey(bid, device.nodeCode!)}, ${start.x}, ${start.s})
      on conflict (node) do update set x = excluded.x, s = excluded.s, at = now()`;
    return { node: device.nodeCode!, business: bid, changes: page.changes, snap: page.next, start };
  }
  const node = device.nodeCode!;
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
  return { node, business: bid, changes: page.changes, cursor: page.next, more: page.more, live: await syncLive(bid) };
}

export async function syncPush(token: string, changes: Change[]) {
  const { device, canWrite } = await deviceForSync(token);
  if (!canWrite) throw new AppError("The plan has ended — this PC can't upload until it is renewed");
  if (changes.length > PUSH_PAGE) throw new AppError(`Send at most ${PUSH_PAGE} changes at a time`);
  const sql = await businessSql(device.businessId);
  const [peer] = await sql<{ x: string; s: string }[]>`select x, s from sync_peers where node = ${peerKey(device.businessId, device.nodeCode!)}`;
  const r = await apply(sql, device.nodeCode!, changes, device.businessId, { seen: peer });
  // the company's other PCs pull this at once (this PC hears it too; its pull then simply finds nothing new)
  if (r.applied) await notifySync(device.businessId);
  return { applied: r.applied, waiting: r.waiting, conflicts: r.conflicts };
}
