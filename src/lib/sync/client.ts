import type { Sql } from "postgres";
import { AppError } from "@/lib/errors";
import { apply, collect, START, SNAP_START, type Change, type Cursor, type SnapPos } from "./engine";
import { applyLinks, linkPage, setLinksOk, type LinkRow } from "./links";
import { QR_MENU_TABLES, REPAIR_ISSUE_TABLES, REPAIR_LAYOUT_TABLES, REPAIR_PRICE_TABLES, WEB_NODE, nodeOf } from "./node";
import { adoptWebBusiness } from "./link-business";
import { zatcaUp } from "./zatca-up";
import { countRecords, pcDetail } from "./pc-check";
import { rebaseIfForeign } from "./rebase";

/**
 * A PC's side of cloud sync (docs/18 §B3b), run by its local app server every minute or so (/api/sync/run, called by
 * the desktop shell with the device token). First a full download of the business — resumable, page by page — then each
 * run: pull the website's changes, push this PC's. Where it got to is kept in sync_meta, so a run cut short by a lost
 * connection simply carries on next time; applying a page twice is harmless (upserts by uid).
 */
type State = { snap?: SnapPos; start?: Cursor; pull?: Cursor; push?: Cursor; refreshed?: number; /** where a page-by-page REFRESH got to */ again?: SnapPos; /** where sending this PC's own links got to */ linksUp?: SnapPos; /** a page of the first download came from a website that did not send links yet */ unlinked?: true };
/**
 * Bump when a field starts to travel that PCs downloaded before did not get: each PC then takes those rows once more.
 * 1: the business row, for country_id (was dropped — countries is local — so the PC showed every business as Indian).
 * 2: the assets bought, for documents.asset_ledger_id (0106): a PC not updated yet drops the column, and the asset would
 *    stay there as a cost without a category.
 * 3: the Fixed assets list and its depreciation (0108): a PC not updated yet has no tables for them and drops the rows.
 * 4: repair prices (0110: brands, models, charge types, charges): the same, page by page (a phone list is thousands of rows).
 * 5: repair issues (0111): which items a charge is used for, and its default charges.
 * 6: the job cards and stickers the shop arranged (0112): a PC not updated yet has no tables for them and drops the rows.
 * 7: the shops, for which of them Super admin turned off (0113): a PC not updated yet drops the column.
 * 8: the links no foreign key describes (links.ts): a PC not updated yet kept the website's own ids in them.
 * 9: repair jobs with another company's job number (0116): a PC not updated yet drops the column.
 * 10: the shops again, for their own payment accounts: a PC not updated yet kept the website's ids in them.
 * 11: the QR menu and the codes on the tables (0118): a PC not updated yet has no tables for it and drops the rows.
 * 12: transfers with a reason (0120): a PC not updated yet drops why, where to and whether they were confirmed.
 * 13: repair warranty claims (0121): a PC not updated yet has no table for them and drops the rows.
 * 14: the days of the Daily money report (0122): a PC not updated yet has no such table and drops them.
 */
const REFRESH = 14;
/** Where the website pings this PC when something changed (near-instant sync, lib/sync/notify.ts). */
/**
 * This PC's device token, for the website's password check at a user's first sign-in here (lib/desktop/login.ts). In
 * memory only — never written to disk by the app server: the shell passes it at start (DESKTOP_DEVICE_TOKEN; setup D has
 * no sync runs) and with each sync run (the newest wins).
 */
let deviceToken: string | null = null;
export const rememberDeviceToken = (token: string) => { deviceToken = token; };
export const currentDeviceToken = () => deviceToken ?? (process.env.DESKTOP_DEVICE_TOKEN || null);

export type SyncLive = { url: string; key: string; topic: string };
export type SyncStatus = { ok: boolean; phase: "download" | "synced"; pulled: number; pushed: number; waiting: number; conflicts: number; /** changes from this PC the website refused (listed on its Settings › Conflicts) */ refused?: number; error?: string; at: string; live?: SyncLive | null; more?: boolean };

async function getMeta<T>(sql: Sql, key: string): Promise<T | undefined> {
  const [r] = await sql<{ v: string }[]>`select value as v from sync_meta where key = ${key}`;
  return r ? (JSON.parse(r.v) as T) : undefined;
}
async function setMeta(sql: Sql, key: string, value: unknown) {
  await sql`insert into sync_meta (key, value) values (${key}, ${JSON.stringify(value)}) on conflict (key) do update set value = excluded.value`;
}

type Remote = { ok: true; [k: string]: unknown } | { ok: false; error: string };
async function call<T>(appUrl: string, path: string, token: string, body: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(new URL(path, appUrl), { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  } catch { throw new AppError("Offline — will sync when the internet is back"); }
  const j = (await r.json().catch(() => ({ ok: false, error: `The website answered ${r.status}` }))) as Remote;
  if (!j.ok) throw new AppError(j.error);
  return j as unknown as T;
}

export async function runSync(sql: Sql, opts: { appUrl: string; token: string; budgetMs?: number }): Promise<SyncStatus> {
  const budget = opts.budgetMs ?? 45_000;
  const until = Date.now() + budget;
  // downloading may use at most 60% of a run: a big change on the website (thousands of products imported) must never
  // keep this PC's own bills from going up — they did wait behind a 6,000-product import (2026-12-05)
  const pullUntil = Date.now() + budget * 0.6;
  let st: State = (await getMeta<State>(sql, "sync.state")) ?? {};
  if (await rebaseIfForeign(sql, st.push)) st = (await getMeta<State>(sql, "sync.state")) ?? {};
  const out: SyncStatus = { ok: true, phase: "synced", pulled: 0, pushed: 0, waiting: 0, conflicts: 0, at: new Date().toISOString() };
  const save = () => setMeta(sql, "sync.state", st);
  const [b] = await sql<{ id: string }[]>`select id::text from businesses order by id limit 1`;
  let behind: string | undefined;
  let linksOk: string[] | undefined; // the PCs whose links are right on the website; undefined: a website that doesn't know links yet
  let caughtUp = false; // this run read the website's changes to the end
  let bid: number | null = b ? Number(b.id) : null;
  try {
    // 1. first download
    if (!st.pull && !st.snap) {
      if (bid != null) throw new AppError("This PC already has its own data (set up offline). Moving that data to cloud sync isn't available yet — ask us to load its backup into the cloud.");
      st.snap = SNAP_START;
    }
    while (st.snap && Date.now() < until) {
      out.phase = "download";
      const page = await call<{ changes: Change[]; snap: SnapPos | null; start?: Cursor; business?: number; linksOk?: string[] }>(opts.appUrl, "/api/sync/pull", opts.token, { snap: st.snap });
      if (page.start) st.start = page.start;
      if (!page.linksOk) st.unlinked = true;
      const r = await apply(sql, WEB_NODE, page.changes, bid);
      bid = r.businessId;
      await adoptWebBusiness(sql, page.business);
      out.pulled += r.applied; out.waiting = r.waiting; out.conflicts += r.conflicts;
      if (page.snap) st.snap = page.snap;
      else { delete st.snap; st.pull = st.start ?? START; delete st.start; st.refreshed = st.unlinked ? 7 : REFRESH; delete st.unlinked; out.phase = "synced"; }
      await save();
    }
    if (st.snap || bid == null) return out; // download continues next run
    // 2. the website's changes
    for (let more = true; more && Date.now() < pullUntil; ) {
      const page = await call<{ changes: Change[]; cursor: Cursor; more: boolean; live?: SyncLive | null; behind?: string; business?: number; linksOk?: string[] }>(opts.appUrl, "/api/sync/pull", opts.token, { cursor: st.pull });
      // the website's number of this business: customer links made here start with it (before this PC's upload below)
      await adoptWebBusiness(sql, page.business);
      if (page.behind) { behind = page.behind; break; } // missed changes (lib/sync/prune.ts): still upload below
      if (page.live !== undefined) out.live = page.live;
      linksOk = page.linksOk;
      // the website has what this PC pushed up to st.push: a row changed here after that was edited apart (sync_reviews)
      if (page.changes.length) { const r = await apply(sql, WEB_NODE, page.changes, bid, { seen: st.push ?? START }); out.pulled += r.applied; out.waiting = r.waiting; out.conflicts += r.conflicts; }
      st.pull = page.cursor; more = page.more; caughtUp = !more;
      await save();
      if (more) out.more = true; else delete out.more;
    }
    // 3. this PC's changes — at least one page every run, however long the download took
    for (let more = true, first = true; more && (first || Date.now() < until); first = false) {
      const page = await collect(sql, bid, st.push ?? START, (origin) => origin === null, 300);
      if (page.changes.length) {
        const r = await call<{ applied: number; waiting: number; conflicts: number }>(opts.appUrl, "/api/sync/push", opts.token, { changes: page.changes });
        out.pushed += r.applied;
        if (r.conflicts) out.refused = (out.refused ?? 0) + r.conflicts;
      }
      st.push = page.next; more = page.more;
      await save();
      if (more) out.more = true;
    }
    // 3-links. once: what this PC's own rows point at (links.ts). Before this version they went up with this PC's ids, which
    // mean nothing on the website. It lists this PC as done afterwards; one that doesn't (moved to a new database) is sent them again.
    if (linksOk && !out.more && !linksOk.includes((await nodeOf(sql)) ?? "")) {
      for (;;) {
        const page = await linkPage(sql, bid, WEB_NODE, st.linksUp ?? SNAP_START);
        const r = await call<{ links?: boolean }>(opts.appUrl, "/api/sync/push", opts.token, { changes: [], links: page.links, linksDone: !page.next }).catch((e) => { if (e instanceof AppError) return null; throw e; });
        if (!r?.links) break; // tried again next run; the bills are up
        if (page.next) st.linksUp = page.next; else delete st.linksUp;
        await save();
        if (!page.next) break;
        if (Date.now() >= until) { out.more = true; break; }
      }
    }
    // 3a. once per REFRESH: those rows again, now that this PC's own edits of them are up. An older website ignores
    // `refresh` and answers a normal pull from `cursor` (just pulled: next to nothing); that answer is not used and this
    // is tried again next run.
    for (const [level, what, tables] of [[1, "businesses", ["businesses"]], [2, "assets", ["documents"]], [3, "depreciation", ["fixed_assets", "depreciation_entries"]], [4, "repair_prices", REPAIR_PRICE_TABLES], [5, "repair_issues", REPAIR_ISSUE_TABLES], [6, "repair_layouts", REPAIR_LAYOUT_TABLES], [7, "shops", ["locations"]], [8, "links", []], [9, "repair_refs", ["repair_jobs"]], [10, "shop_accounts", ["locations"]], [11, "qr_menu", QR_MENU_TABLES], [12, "transfer_reasons", ["money_vouchers"]], [13, "repair_claims", ["repair_warranty_claims"]], [14, "money_days", ["money_days"]]] as Array<[number, string, string[]]>) {
      if ((st.refreshed ?? 0) >= level || out.more || behind) continue;
      let done = false;
      while (!done) {
        // a website that doesn't know `what` yet refuses the request: the bills are synced, so that is not a failed run
        const page = await call<{ changes: Change[]; links?: LinkRow[]; refresh?: string; snap?: SnapPos | null }>(opts.appUrl, "/api/sync/pull", opts.token, { refresh: what, cursor: st.pull, ...(st.again ? { snap: st.again } : {}) }).catch((e) => { if (e instanceof AppError) return null; throw e; });
        if (page?.refresh !== what) break;
        if (what === "links") out.pulled += (await applyLinks(sql, WEB_NODE, page.links ?? [], bid)).changed;
        else out.pulled += (await apply(sql, WEB_NODE, page.changes.filter((c) => tables.includes(c.t)), bid, { seen: st.push ?? START })).applied;
        if (page.snap) { st.again = page.snap; await save(); if (Date.now() >= until) { out.more = true; break; } }
        else { delete st.again; done = true; }
      }
      if (!done) break;
      st.refreshed = level;
      await save();
    }
    // whose links are right here: the website's, and those of the PCs it has put right (their rows have all been read)
    if (linksOk && caughtUp && (st.refreshed ?? 0) >= 8) await setLinksOk(sql, bid, [WEB_NODE, ...linksOk]);
    // 3b. ZATCA (docs/36 §9): this PC's signed bills up to the website, the answers it got for them down. Best effort —
    // a website without /api/sync/zatca yet, or a problem here, never fails the sync of the bills themselves.
    if (!st.snap) await zatcaUp(sql, (path, body) => call(opts.appUrl, path, opts.token, body), until).catch((e) => console.error("zatca up:", e instanceof Error ? e.message : e));
    // 4. tell the website what is still waiting here and whether this is the shop PC, so nobody takes cloud sync away
    // while bills sit on this PC (docs/18 §0 "Changing setup"). Best effort: an older website simply ignores it.
    if (!st.snap) await report(sql, opts, bid, caughtUp).catch(() => {});
    if (behind) { out.ok = false; out.error = behind; }
  } catch (e) {
    out.ok = false;
    out.error = e instanceof AppError ? e.message : "Sync failed — will try again";
    if (!(e instanceof AppError)) console.error("sync", e);
  }
  await setMeta(sql, "sync.status", out);
  return out;
}

/**
 * The end of a run. `detail` is what Super admin › Move to offline checks (docs/40 §3). The records are counted only when
 * the website asks for it (`count`), and only with nothing waiting either way, so both sides hold the same records.
 */
async function report(sql: Sql, opts: { appUrl: string; token: string }, bid: number, caughtUp: boolean) {
  const hub = process.env.HOSTNAME === "0.0.0.0";
  const send = async (counts?: Awaited<ReturnType<typeof countRecords>>) => {
    const pending = await pendingLocal(sql);
    // the detail is extra: a problem reading it never keeps "still to send" from being told
    const detail = await pcDetail(sql, bid, caughtUp).catch((e) => { console.error("sync report:", e instanceof Error ? e.message : e); return undefined; });
    const r = await call<{ count?: boolean }>(opts.appUrl, "/api/sync/pull", opts.token, { report: { pending, hub, ...(detail ? { detail: { ...detail, ...(counts && !pending ? { counts } : {}) } } : {}) } });
    return { count: r.count === true, pending };
  };
  const r = await send();
  if (r.count && !r.pending && caughtUp) await send(await countRecords(sql, bid));
}

/** The last run's result and whether the first download is done — for Settings › Sync and the sync badge. */
export async function syncStatus(sql: Sql): Promise<{ last: SyncStatus | null; downloaded: boolean; conflicts: number }> {
  const st = (await getMeta<State>(sql, "sync.state")) ?? {};
  const [c] = await sql<{ n: number }[]>`select count(*)::int as n from sync_conflicts where resolved_at is null`;
  return { last: (await getMeta<SyncStatus>(sql, "sync.status")) ?? null, downloaded: !!st.pull, conflicts: c?.n ?? 0 };
}

/**
 * Has this PC made anything not yet sent? Local only — checked every few seconds by the desktop shell, so a bill goes up
 * within seconds of being saved while costing the website nothing when there is nothing to send.
 */
export async function pendingLocal(sql: Sql): Promise<boolean> {
  const st = (await getMeta<State>(sql, "sync.state")) ?? {};
  if (!st.pull) return false; // not downloaded yet: the first runs do that
  const from = st.push ?? START;
  const [r] = await sql<{ p: boolean }[]>`select exists (select 1 from sync_changes where origin is null
    and (xid, seq) > (${from.x}::xid8, ${from.s}::bigint)) as p`;
  return !!r?.p;
}
