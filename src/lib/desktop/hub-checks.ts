import type { HubNow, HubProbe } from "./hub";

/**
 * docs/18 §7h — what Settings › Shop PC warns about (Health) and checks (Network). Pure: the page passes what it read,
 * so the rules are tested on their own (tests/hub-checks.test.ts).
 */

export type HubAlert = { tone: "error" | "info"; title: string; text: string; tab?: "devices" | "network" };
export type SyncInfo = { on: boolean; ok: boolean | null; at: string | null; waiting: number; error: string | null; conflicts: number };

const GB = 1024 ** 3;
export const DISK_LOW_BYTES = 5 * GB;

/** docs/38: the places off this PC that backups are copied to, and when a copy last reached one. */
export type OffPcInfo = { places: number; lastOkAt: number | null };

export function hubAlerts(n: HubNow, probe: HubProbe | null, sync: SyncInfo, waitingDevices: number, now = Date.now(), offPc: OffPcInfo | null = null): HubAlert[] {
  const out: HubAlert[] = [];
  if (waitingDevices > 0) out.push({ tone: "info", title: `${waitingDevices} new device${waitingDevices > 1 ? "s" : ""} waiting.`, text: "Approve or refuse on the Devices tab.", tab: "devices" });
  if (probe?.sleepMinutes) out.push({ tone: "error", title: "Sleep is on.", text: `This PC goes to sleep after ${probe.sleepMinutes} min with nobody using it — every counter stops billing while it sleeps. Set sleep to Never (Windows Settings › System › Power).` });
  if (n.diskFree != null && n.diskTotal && (n.diskFree < DISK_LOW_BYTES || n.diskFree / n.diskTotal < 0.05)) {
    out.push({ tone: "error", title: "Disk almost full.", text: `${(n.diskFree / GB).toFixed(1)} GB free of ${Math.round(n.diskTotal / GB)} GB. Backups and the database need room — free some space.` });
  }
  if (n.memTotal && n.memUsed / n.memTotal > 0.92) out.push({ tone: "error", title: "Memory nearly full.", text: "Close other programs on this PC, or add memory — the app slows down for every counter." });
  if (sync.on && sync.ok === false) out.push({ tone: "error", title: "Cloud sync isn't working.", text: sync.error ? `Last try: ${sync.error}` : "The last sync with the website failed. Bills stay safe on this PC and go up once it works." });
  if (sync.on && sync.conflicts > 0) out.push({ tone: "error", title: `${sync.conflicts} sync conflict${sync.conflicts > 1 ? "s" : ""} to look at.`, text: "Settings › Conflicts." });
  if (probe && probe.backupDir != null) {
    const age = probe.lastBackupAt ? now - probe.lastBackupAt : Infinity;
    if (age > 48 * 3600_000) out.push({ tone: "error", title: probe.lastBackupAt ? "No backup for 2 days." : "No backup yet.", text: "This PC backs up every day while the app is open. Use This PC › Back up now, and keep the app open." });
    // a copy off this PC (docs/38): a broken or stolen PC takes the backups in its own folder with it
    else if (offPc?.places && (!offPc.lastOkAt || now - offPc.lastOkAt > 48 * 3600_000)) out.push({ tone: "error", title: "No copy has left this PC in 2 days.", text: "Settings › Backups shows why — no internet, or a place that refuses the copy." });
  }
  if (probe && probe.otherHubs.length) out.push({ tone: "error", title: "Another shop PC of this business is on this Wi-Fi.", text: `${probe.otherHubs.map((h) => h.name || h.address).join(", ")} — bills split over two PCs. Make one of them a counter (File › Change setup).`, tab: "network" });
  return out;
}

export type HubCheck = { key: string; ok: boolean | null; title: string; detail: string; fix?: string; action?: "firewall" | "copy-mac" };

export function networkChecks(v: {
  sharing: boolean; port: number; probe: HubProbe | null; reach: Array<{ address: string; ok: boolean; ms: number }>; addresses: string[];
}): HubCheck[] {
  const { probe, reach } = v;
  const out: HubCheck[] = [];
  out.push(v.sharing
    ? { key: "sharing", ok: true, title: "Sharing on shop Wi-Fi is on", detail: "The app listens on all of this PC's networks." }
    : { key: "sharing", ok: false, title: "Sharing on shop Wi-Fi is off", detail: "Other devices can't open this PC.", fix: "Turn it on in the app menu: This PC › Share on shop Wi-Fi (hub)." });
  if (!v.addresses.length) out.push({ key: "network", ok: false, title: "Not on a shop network", detail: "This PC has no Wi-Fi or cable address the counters could reach.", fix: "Connect this PC to the shop Wi-Fi (or a cable to the router)." });
  const bad = reach.filter((r) => !r.ok);
  if (reach.length) out.push(bad.length
    ? { key: "port", ok: false, title: `Port ${v.port} doesn't answer on ${bad.map((r) => r.address).join(", ")}`, detail: "Something on this PC stops the app's port being reached.", fix: "Restart the app. If it stays red, another program may be holding the port — the app moves to 3018 or 3019 on its next start." }
    : { key: "port", ok: true, title: `Port ${v.port} is open`, detail: `Reached on ${reach.map((r) => `${r.address} (${r.ms} ms)`).join(", ")}.` });
  if (!probe) {
    out.push({ key: "probe", ok: null, title: "PC checks not run yet", detail: "Press Check again (it takes a few seconds)." });
    return out;
  }
  const win = probe.platform === "win32";
  if (probe.firewall === "ok") out.push({ key: "firewall", ok: true, title: "The firewall lets the Wi-Fi in", detail: win ? "Windows Firewall allows this app on private networks." : "The Mac's firewall allows this app." });
  else if (probe.firewall === "off") out.push({ key: "firewall", ok: true, title: "The firewall is off for this network", detail: "Nothing blocks the counters." });
  else if (probe.firewall === "missing" || probe.firewall === "blocked") out.push({
    key: "firewall", ok: false, title: probe.firewall === "blocked" ? "The firewall blocks other devices" : "The firewall may block other devices",
    detail: win ? (probe.firewall === "blocked" ? "A Windows Firewall rule blocks this app on private networks." : "No Windows Firewall rule allows this app on private networks.") : "The Mac's firewall blocks this app.",
    fix: win ? "Click Fix it (Windows asks for permission once), or: Windows Security › Firewall › Allow an app › tick “Quikpair ERP” for Private." : "System Settings › Network › Firewall › Options: allow “Billing & Orders”.",
    action: probe.firewallFixable ? "firewall" : undefined,
  });
  else out.push({ key: "firewall", ok: null, title: "Firewall: couldn't tell", detail: "If counters can't connect, allow “Quikpair ERP” through the firewall for private networks." });
  if (probe.discovery === true) out.push({ key: "discovery", ok: true, title: "Discovery is answering", detail: "Counters and tablets asking “who's there?” on the Wi-Fi get this PC's name and port — they find it by themselves." });
  else if (probe.discovery === false) out.push({ key: "discovery", ok: false, title: "Discovery isn't answering", detail: "Counters can still find this PC by searching the Wi-Fi, just more slowly.", fix: "Allow the app through the firewall (above), then restart the app." });
  if (probe.dhcp === true) out.push({
    key: "address", ok: false, title: "The address can change",
    detail: "The router gives this address out for a while only. Counters and tablets follow it by themselves; the TV and phones with the link don't.",
    fix: `In the router${probe.gateway ? ` (http://${probe.gateway})` : ""} find “DHCP reservation” / “static lease” and reserve ${v.addresses[0] ?? "this address"} for this PC${probe.mac ? ` (MAC ${probe.mac})` : ""}.`,
    action: probe.mac ? "copy-mac" : undefined,
  });
  else if (probe.dhcp === false) out.push({ key: "address", ok: true, title: "The address is fixed", detail: "This PC's address is set by hand, so it doesn't change." });
  if (probe.networkCategory) out.push(probe.networkCategory === "Public"
    ? { key: "category", ok: false, title: "Windows treats this network as Public", detail: `“${probe.networkName ?? "This network"}” is Public, so Windows hides this PC from other devices.`, fix: "Windows Settings › Network & internet › Wi-Fi (or Ethernet) › this network › Network profile type: Private." }
    : { key: "category", ok: true, title: `Network type is ${probe.networkCategory === "DomainAuthenticated" ? "Domain" : probe.networkCategory}`, detail: `“${probe.networkName ?? "This network"}” lets devices see each other.` });
  out.push(probe.otherHubs.length
    ? { key: "one-hub", ok: false, title: "Two shop PCs on this Wi-Fi", detail: `Also running this business: ${probe.otherHubs.map((h) => `${h.name || "?"} (${h.address})`).join(", ")}.`, fix: "Keep one shop PC; make the other a counter (File › Change setup) so all bills are in one place." }
    : { key: "one-hub", ok: true, title: "Only one shop PC on this Wi-Fi", detail: "No other PC holding this business answered." });
  out.push({ key: "guest", ok: null, title: "Guest Wi-Fi", detail: "Can't tell from here. Devices on a guest network usually can't reach each other — put them on the main Wi-Fi." });
  return out;
}
