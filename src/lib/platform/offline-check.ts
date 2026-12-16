import { COUNTED, countsWanted, type PcCheck } from "@/lib/sync/pc-check";
import { isCounter, sendState, syncingPcs, type SyncPc } from "./running-setup";

/**
 * docs/40 §3 — can this company leave the cloud and carry on at one shop PC? Pure: facts in, a list of checks out.
 * `block` must be put right first, `warn` is something the customer should know, `ok` is done. Nothing is changed here.
 */
export type CheckPc = SyncPc & { syncDetail: PcCheck | null; checkWantedAt: Date | null; appVersion: string | null; workAs?: "hub" | null; workAsAt?: Date | null; counterOf?: number | null };
export type OfflineFacts = {
  pcs: CheckPc[];
  /** the PC that would keep the data (else the shop PC, else the one that synced last) */
  chosenId: number | null;
  shops: number;
  users: Array<{ uid: string; name: string }>;
  /** PCs of this company may work straight on its cloud database (setup D) */
  direct: boolean;
  zatca: { on: boolean; waiting: number };
  uaeEinvoicing: boolean;
  online: { store: boolean; whatsapp: boolean; ai: number };
  /** customers paying online: an account in use, and payments or refunds not finished yet */
  payments: { on: boolean; open: number };
  /** the website is closed and the PC is taking the rest (docs/40 §4.3); null before that */
  closing: { at: Date | null; settled: boolean; unread: boolean; backupBefore: string | null } | null;
  files: number;
  /** on the website: rows waiting for another row · changes of any PC it refused, not decided yet */
  web: { held: number; refused: number };
  offlineDays: number;
};
export type Check = { key: string; level: "block" | "warn" | "ok"; title: string; detail?: string };

/** Reports older than this don't say how things are now. */
export const FRESH_MS = 60 * 60_000;
export const pcLabel = (d: { name: string | null; nodeCode: string | null }) => `${d.name ?? "PC"}${d.nodeCode ? ` (${d.nodeCode})` : ""}`;
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const list = (names: string[], max = 8) => names.slice(0, max).join(", ") + (names.length > max ? ` and ${names.length - max} more` : "");

export function choosePc(pcs: CheckPc[], chosenId: number | null, now = Date.now()): CheckPc | null {
  const on = syncingPcs(pcs, now);
  const at = (d: CheckPc) => new Date(d.syncAt!).getTime();
  return on.find((d) => d.id === chosenId) ?? [...on].sort((a, b) => Number(b.isHub === true) - Number(a.isHub === true) || at(b) - at(a))[0] ?? null;
}

/**
 * Each registered PC in the words of the page. `shop` keeps the data afterwards; `copy` (setup C) and `direct` (setup D,
 * straight on the cloud database) must become counters first; `idle` is registered but does nothing that could get lost.
 */
export type PcRow = { id: number; label: string; is: "shop" | "becoming" | "copy" | "direct" | "counter" | "idle"; asked: boolean; sent: boolean };
export function pcRows(pcs: CheckPc[], shop: CheckPc | null, direct: boolean, now = Date.now()): PcRow[] {
  return pcs.filter((d) => !d.revokedAt).map((d) => {
    const copy = syncingPcs([d], now).length > 0;
    const is = d.id === shop?.id ? "shop" : isCounter(d) ? "counter" : copy ? "copy" : d.workAs === "hub" ? "becoming" : direct ? "direct" : "idle";
    return { id: d.id, label: pcLabel(d), is, asked: d.counterOf != null && !d.counterAt && is !== "shop", sent: !copy || sendState(d) === "sent" };
  });
}

/** The tables whose count or total differs between the PC and the website. */
export function differences(d: PcCheck | null): Array<(typeof COUNTED)[number]> {
  const c = d?.counted;
  return c ? COUNTED.filter(({ key }) => c.pc[key].n !== c.web[key].n || c.pc[key].total !== c.web[key].total) : [];
}

export function offlineChecks(f: OfflineFacts, now = Date.now()): { pc: CheckPc | null; checks: Check[]; ready: boolean } {
  const out: Check[] = [];
  const add = (key: string, level: Check["level"], title: string, detail?: string) => out.push({ key, level, title, detail });
  const closing = f.closing;
  // once the website is closed, the PC chosen then is the only one that will do
  const pick = choosePc(f.pcs, f.chosenId, now), pc = closing && pick?.id !== f.chosenId ? null : pick;
  const since = (at: Date | string | null | undefined) => !!closing?.at && !!at && new Date(at) > new Date(closing.at);
  if (closing) {
    if (!closing.at) add("closed", "block", "The website did not close completely", "Cancel the move, then start it again.");
    else if (!closing.settled) add("closed", "block", "The website is still finishing its last work", "This takes a moment. If it stays, cancel the move and start it again.");
    else add("closed", "ok", "The website is closed and nothing more is written there");
  }

  const rows = pcRows(f.pcs, pc, f.direct, now), of = (is: PcRow["is"]) => rows.filter((r) => r.is === is);
  if (!pc && closing) add("pc", "block", "The chosen PC is no longer registered or syncing", "Cancel the move.");
  else if (!pc && of("becoming").length) add("pc", "block", `${of("becoming")[0]!.label} is becoming the shop PC`, "On that PC, with the internet on: Company › Sync company details, then Restart now. It downloads the whole business first.");
  else if (!pc) add("pc", "block", "No PC has a copy of this business", f.direct
    ? "Its PCs work straight on the cloud database and keep no data. Choose one in the list above and make it the shop PC."
    : "Turn on Hub + cloud sync in Setup, then let the shop PC download the business.");
  else {
    const d = pc.syncDetail, name = pcLabel(pc);
    const fresh = !!pc.syncReportAt && now - new Date(pc.syncReportAt).getTime() < FRESH_MS;
    if (!fresh) add("online", "block", `${name} has not reported in the last hour`, "Open the app on that PC with the internet on.");
    else if (closing && !since(pc.syncReportAt)) add("online", "block", `${name} has not reported since the website closed`, "Open the app on that PC with the internet on.");
    else add("online", "ok", `${name} is connected`);

    const sent = sendState(pc);
    if (sent === "sent") add("sent", "ok", "The PC has sent everything");
    else add("sent", "block", sent === "waiting" ? "The PC still has changes to send" : "The PC has not said that it sent everything", "Leave it open with the internet on until it finishes.");

    if (!d) add("report", "block", "The app on this PC is too old to be checked", `Update the desktop app${pc.appVersion ? ` (it has ${pc.appVersion})` : ""}, then check again.`);
    else {
      if (d.caughtUp && !closing?.unread) add("received", "ok", "The PC has received everything from the website");
      else add("received", "block", "The PC has not received everything from the website", "Leave it open with the internet on. If this stays, the PC may need to be set up again.");
      const stuck = [d.held && `${many(d.held, "record")} waiting for another record`, d.refused && `${many(d.refused, "refused change")}`, d.reviews && `${many(d.reviews, "conflict")} to decide`].filter(Boolean) as string[];
      if (stuck.length) add("stuck", "block", "Some records are stuck in sync", `${stuck.join(", ")}. See Settings › Sync and Settings › Conflicts on the PC.`);
      else add("stuck", "ok", "No records are stuck in sync");

      const diff = differences(d);
      if (!d.counted) add("counts", "block", "The records have not been compared yet", "Press Check now.");
      else if (diff.length) add("counts", "block", "The PC and the website do not match", `Different: ${diff.map((x) => x.label.toLowerCase()).join(", ")}. A bill made during the check can cause this, so check again first.`);
      else if (countsWanted(pc.checkWantedAt, d) || (closing && !since(d.counted.at))) add("counts", "block", "Waiting for the PC to count its records");
      else if (now - new Date(d.counted.at).getTime() >= FRESH_MS) add("counts", "block", "The last comparison is more than an hour old", "Press Check now.");
      else add("counts", "ok", "The PC and the website hold the same records");

      const never = f.users.filter((u) => !d.signedIn.includes(u.uid)).map((u) => u.name);
      if (never.length) add("users", "warn", `${many(never.length, "user")} can't sign in on this PC without the website`, `${list(never)}. Each must sign in there once while it is online.`);
      else add("users", "ok", "Every user can sign in on this PC");

      if (closing && (!d.lastBackupAt || d.lastBackupAt === closing.backupBefore)) add("backup", "block", "Make a backup on the PC now", "On the PC: File › Back up now. It must be newer than the closing of the website.");
      else if (!d.lastBackupAt) add("backup", "warn", "This PC has no backup yet", "Make one on the PC first: afterwards it holds the only live copy.");
      else if (!d.backupPlaces) add("backup", "warn", "Backups are kept only on this PC", "Add a second place, such as Google Drive or a USB drive, in Settings › Backups.");
      else add("backup", "ok", "Backups are also copied off this PC");
    }

    const copies = of("copy"), straight = of("direct");
    if (copies.length) add("others", "block", `${many(copies.length, "other PC")} also ${copies.length === 1 ? "keeps" : "keep"} a copy`, `${list(copies.map((x) => `${x.label}${x.sent ? "" : ", not everything sent"}`))}. Each would carry on alone. Make each a counter of the shop PC in the list above.`);
    if (straight.length) add("direct", "block", `${many(straight.length, "other PC")} ${straight.length === 1 ? "works" : "work"} straight on the cloud database`, `${list(straight.map((x) => x.label))}. They stop when the website closes. Make each a counter of the shop PC in the list above, or remove it in PCs & keys if it is not used.`);
    else if (f.direct) add("direct", "warn", "Change the PCs' database password afterwards", "PCs that worked on the cloud database may still hold its login. They can't change the old copy, but they could read it.");
    if ((copies.length || straight.length || of("counter").length) && pc.isHub === false) add("share", "block", `${pcLabel(pc)} is not shared on the shop Wi-Fi`, "The other PCs could not work on it. On that PC: This PC › Share on shop Wi-Fi.");
  }
  if (f.web.held || f.web.refused) add("web", "block", "Some records are stuck on the website", `${[f.web.held && `${many(f.web.held, "record")} waiting for another record`, f.web.refused && `${many(f.web.refused, "refused change")}`].filter(Boolean).join(", ")}. They would not reach the shop PC. See Settings › Conflicts on the website.`);

  if (f.zatca.on) add("zatca", "block", "Saudi e-invoicing (ZATCA) is on", `Working without the website copy has not been tested for ZATCA yet.${f.zatca.waiting ? ` ${many(f.zatca.waiting, "bill")} also ${f.zatca.waiting === 1 ? "has" : "have"} no final answer.` : ""}`);
  if (f.uaeEinvoicing) add("uae", "block", "UAE e-invoicing is on", "It sends bills through the website, so it would stop.");

  if (f.payments.on) add("payments", "block", "Customers can pay online", "Turn online payments off in the online store settings first, so no payment arrives after the website has closed.");
  else if (f.payments.open) add("payments", "block", `${many(f.payments.open, "online payment or refund", "online payments or refunds")} not finished yet`, "Wait until they are done, or half an hour after a customer left one open.");

  if (!closing) add("website", "warn", "The website closes for this business", "Staff can't open it in a browser or from outside the shop, and the owner can't look in remotely. Tablets must connect to the shop PC.");
  if (f.shops > 1) add("shops", "warn", `This business has ${f.shops} shops`, "Only devices on the same network as the shop PC can work afterwards.");
  const lost = [f.online.store && "online store", f.online.whatsapp && "WhatsApp", f.online.ai && `AI assistants (${f.online.ai} connected)`].filter(Boolean) as string[];
  if (lost.length) add("features", "warn", "Online features will stop", `In use now: ${lost.join(", ")}.`);
  if (f.files) add("files", "warn", `${many(f.files, "photo or file", "photos and files")} may be missing on the PC`, "Files do not sync yet, so any added on the website stay there.");
  add("back", "warn", "Going back online later needs this PC or its latest backup", "Super admin can bring the company back at any time. The PC then sends everything it made while offline.");
  add("licence", "warn", `The PC must go online once every ${many(f.offlineDays, "day")}`, "This is the plan's offline licence period. A code from Super admin also works.");

  const rank = { block: 0, warn: 1, ok: 2 };
  out.sort((a, b) => rank[a.level] - rank[b.level]);
  return { pc, checks: out, ready: !out.some((c) => c.level === "block") };
}
