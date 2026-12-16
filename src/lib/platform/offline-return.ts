import { differences, FRESH_MS, pcLabel, type Check, type CheckPc } from "./offline-check";
import { sendState } from "./running-setup";
import { countsWanted } from "@/lib/sync/pc-check";

/**
 * docs/40 §6 — a company that works offline on its shop PC goes back online. Pure: facts in, a list of checks out.
 * Before the start (`started` null): is there a PC to bring the data back? After it: does the website hold everything?
 */
export type ReturnPc = CheckPc & { lastSeenAt: Date | null };
export type ReturnFacts = {
  pcs: ReturnPc[];
  chosenId: number | null;
  /** the plan lets its PCs upload now */
  canWrite: boolean;
  /** when the company's website closed, and its move to the PC was finished */
  finishedAt: Date | null;
  /** before the move its PCs worked straight on the cloud database (setup D) */
  direct?: boolean;
  started: {
    at: Date; preparing: boolean;
    /** on the website: rows waiting for another row · changes it refused since the start */
    held: number; refused: number;
    newestBill: Date | null;
    /** users who may sign in but have no website login yet (added on the PC) */
    noLogin: string[];
    /** photos and files added on the PC: only their names travel */
    files: number;
  } | null;
};
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const list = (names: string[], max = 8) => names.slice(0, max).join(", ") + (names.length > max ? ` and ${names.length - max} more` : "");
const SEEN_MS = 24 * 3600_000;

/** The PC that brings the data back: the one chosen, else the one last heard from. */
export const returnPc = (pcs: ReturnPc[], chosenId: number | null): ReturnPc | null =>
  pcs.find((d) => d.id === chosenId) ?? [...pcs].sort((a, b) => Number(b.lastSeenAt ?? 0) - Number(a.lastSeenAt ?? 0))[0] ?? null;

export function returnChecks(f: ReturnFacts, now = Date.now()): { pc: ReturnPc | null; checks: Check[]; ready: boolean } {
  const out: Check[] = [];
  const add = (key: string, level: Check["level"], title: string, detail?: string) => out.push({ key, level, title, detail });
  const go = f.started;
  const pc = go ? f.pcs.find((d) => d.id === f.chosenId) ?? null : returnPc(f.pcs, f.chosenId);

  if (!f.canWrite) add("plan", "block", "The plan has ended or is paused", "Renew it first. Until then its PC may not send anything.");
  if (f.direct) add("direct", "warn", "Change the PCs' database password", "This company's PCs worked straight on its cloud database and may still hold the login. Change that password in its database project, if not done yet. Save the new one in the Data tab once the company is online again.");
  if (!pc) add("pc", "block", go ? "The chosen PC is no longer registered" : "No PC is registered for this company",
    go ? "Press Stay offline, then start again with the PC that has the data." : "Activate a PC with a key and restore the shop PC's latest backup on it.");
  else if (!go) {
    if (!pc.lastSeenAt || now - new Date(pc.lastSeenAt).getTime() > SEEN_MS) add("seen", "warn", `${pcLabel(pc)} was not online in the last day`, "The website stays closed until that PC is online and has sent everything.");
    else add("seen", "ok", `${pcLabel(pc)} was online in the last day`);
    add("pick", "warn", `${pcLabel(pc)} must be the PC the shop bills on`, "What it holds becomes the website's data. If it was set up from a backup, anything made after that backup is missing.");
    add("restart", "warn", "The app on that PC asks for one restart", "On the PC: Company › Sync company details, then Restart now. Otherwise it asks by itself within an hour. Billing can go on afterwards.");
  } else {
    const d = pc.syncDetail, name = pcLabel(pc);
    const since = (at: Date | string | null | undefined) => !!at && new Date(at) > new Date(go.at);
    const reported = since(pc.syncReportAt);
    if (go.preparing) add("ready", "block", "The website did not get ready", "Press Stay offline, then start again.");
    if (!reported) add("online", "block", `${name} has not started sending yet`, "On the PC, with the internet on: Company › Sync company details, then Restart now.");
    else if (now - new Date(pc.syncReportAt!).getTime() >= FRESH_MS) add("online", "block", `${name} has not reported in the last hour`, "Open the app on that PC with the internet on.");
    else add("online", "ok", `${name} is connected`);

    if (reported) {
      if (sendState(pc) === "sent") add("sent", "ok", "The PC has sent everything");
      else add("sent", "block", "The PC is still sending", "After a long time offline this can take a while. Leave the app open with the internet on.");
      if (!d) add("report", "block", "The app on this PC is too old to be checked", `Update the desktop app${pc.appVersion ? ` (it has ${pc.appVersion})` : ""}.`);
      else {
        if (d.caughtUp) add("received", "ok", "The PC has read everything from the website");
        else add("received", "block", "The PC is missing changes the website made before it closed", "It was probably restored from a backup made before the move. Ask us: this can't be put right with a button.");
        if (go.held) add("held", "block", `${many(go.held, "record")} on the website wait for another record`, "They should arrive with the next records. If this stays, ask us.");
        const stuck = [go.refused && `${many(go.refused, "change")} refused by the website`, d.held && `${many(d.held, "record")} waiting on the PC`, d.refused && `${many(d.refused, "change")} refused on the PC`, d.reviews && `${many(d.reviews, "conflict")} to decide`].filter(Boolean) as string[];
        if (stuck.length) add("stuck", "warn", "Some changes need a person", `${stuck.join(", ")}. They stay listed in Settings › Conflicts, on the website once it is open.`);

        const diff = differences(d);
        if (!d.counted || !since(d.counted.at) || countsWanted(pc.checkWantedAt, d)) add("counts", "block", "Waiting for the PC to count its records");
        // what the website refused is missing there for a known reason and can only be decided once it is open
        else if (diff.length) add("counts", go.refused ? "warn" : "block", "The PC and the website do not match", `Different: ${diff.map((x) => x.label.toLowerCase()).join(", ")}. ${go.refused ? "The refused changes can cause this." : "A bill made during the count can cause this; it is counted again by itself."}`);
        else if (now - new Date(d.counted.at).getTime() >= FRESH_MS) add("counts", "block", "The last comparison is more than an hour old", "Press Check now.");
        else add("counts", "ok", "The PC and the website hold the same records");

        // an old backup agrees with the old cloud copy too: only a person knows whether the shop billed meanwhile
        if (!go.newestBill || (f.finishedAt && new Date(go.newestBill) < new Date(f.finishedAt))) add("newest", "warn", "No bill was made since this company went offline", "If the shop did bill meanwhile, this PC holds an old backup. Press Stay offline, then start again with the PC with the latest data.");
      }
    }
    if (go.noLogin.length) add("users", "warn", `${many(go.noLogin.length, "user")} can't sign in on the website yet`, `${list(go.noLogin)}. They were added on the PC. Set a password for each on the website once it is open.`);
    if (go.files) add("files", "warn", `${many(go.files, "photo or file", "photos and files")} stay on the PC`, "Files added while offline do not sync, so the website can't show them.");
  }
  const others = f.pcs.filter((x) => x.id !== pc?.id);
  if (others.length) add("others", "warn", `${many(others.length, "other PC")} will be removed`, `${list(others.map(pcLabel))}. ${others.length === 1 ? "It may hold" : "They may hold"} an old copy. Activate again later if needed.`);

  const rank = { block: 0, warn: 1, ok: 2 };
  out.sort((a, b) => rank[a.level] - rank[b.level]);
  return { pc, checks: out, ready: !out.some((c) => c.level === "block") };
}
