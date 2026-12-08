import { app } from "electron";
import { dataDir } from "./companies";
import { execFile } from "node:child_process";
import dgram from "node:dgram";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkHost } from "./fallback";
import { DISCOVER_ASK, DISCOVERY_PORT, discoverLan, lanAddresses } from "./lan-scan";

/**
 * The shop PC's own checks for Settings › Shop PC (docs/18 §7h): what only the OS can say — does the PC go to sleep,
 * does the firewall let the Wi-Fi in, what network is it on, does it answer "who's there?", is another shop PC of the
 * same business on the Wi-Fi. Written to <userData>/hub-status.json (the app server reads it; it can't run OS tools).
 * Shape: HubProbe in src/lib/desktop/hub.ts.
 */
export type ProbeInput = { port: number; sharing: boolean; business: string | null; lastBackupAt: number | null; backupDir: string | null };

const run = (cmd: string, args: string[], ms = 8000) => new Promise<string>((resolve) => {
  execFile(cmd, args, { timeout: ms, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (_err, out) => resolve(String(out ?? "")));
});
const powershell = (script: string, ms = 15_000) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], ms);
const psq = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** The .app bundle on a Mac (what its firewall lists), the .exe on Windows. */
const appPath = () => (process.platform === "darwin" ? process.execPath.replace(/(\.app)\/.*$/, "$1") : process.execPath);

type Win = { fw?: string; rules?: Array<{ a: string; p: string }> | { a: string; p: string }; net?: Array<{ n: string; c: string; i: string }> | { n: string; c: string; i: string };
  ip?: Array<{ i: string; g: string; d: string; a: string }> | { i: string; g: string; d: string; a: string } };
const list = <T,>(v: T[] | T | undefined): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);

async function windows(lanIp: string | null) {
  const out = await powershell(`$ErrorActionPreference='SilentlyContinue'
$exe = ${psq(appPath())}
$fw = (Get-NetFirewallProfile -Name Private).Enabled
$rules = @(Get-NetFirewallApplicationFilter -Program $exe | Get-NetFirewallRule | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' } | ForEach-Object { @{ a = $_.Action.ToString(); p = $_.Profile.ToString() } })
$net = @(Get-NetConnectionProfile | ForEach-Object { @{ n = $_.Name; c = $_.NetworkCategory.ToString(); i = $_.InterfaceAlias } })
$ip = @(Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } | ForEach-Object { @{ i = $_.InterfaceAlias; g = $_.IPv4DefaultGateway.NextHop; d = (Get-NetIPInterface -InterfaceIndex $_.InterfaceIndex -AddressFamily IPv4).Dhcp.ToString(); a = [string]($_.IPv4Address.IPAddress | Select-Object -First 1) } })
@{ fw = [string]$fw; rules = $rules; net = $net; ip = $ip } | ConvertTo-Json -Depth 4 -Compress`);
  let w: Win = {};
  try { w = JSON.parse(out.trim()) as Win; } catch { /* PowerShell missing or blocked: all unknown */ }
  const ips = list(w.ip);
  const mine = ips.find((x) => x.a === lanIp) ?? ips[0];
  const net = list(w.net).find((n) => n.i === mine?.i) ?? list(w.net)[0];
  const rules = list(w.rules);
  const privateOk = (p: string) => /Any|Private/i.test(p);
  const firewall = !w.fw ? "unknown" as const
    : w.fw === "False" ? "off" as const
    : rules.some((r) => r.a === "Block" && privateOk(r.p)) ? "blocked" as const
    : rules.some((r) => r.a === "Allow" && privateOk(r.p)) ? "ok" as const : "missing" as const;
  // sleep on mains power: "Current AC Power Setting Index: 0x00000708" (seconds)
  const pc = await run("powercfg", ["/q", "SCHEME_CURRENT", "SUB_SLEEP", "STANDBYIDLE"]);
  const ac = /AC Power Setting Index:\s*0x([0-9a-f]+)/i.exec(pc);
  return {
    firewall, firewallFixable: firewall === "missing" || firewall === "blocked",
    networkName: net?.n ?? null, networkCategory: net?.c ?? null,
    dhcp: mine ? mine.d === "Enabled" : null, gateway: mine?.g ?? null,
    sleepMinutes: ac ? Math.round(parseInt(ac[1]!, 16) / 60) : null,
  };
}

async function mac(iface: string | null) {
  const fw = "/usr/libexec/ApplicationFirewall/socketfilterfw";
  const state = await run(fw, ["--getglobalstate"]);
  let firewall: "ok" | "off" | "blocked" | "unknown" = /disabled|State = 0/i.test(state) ? "off" : /enabled|State = [12]/i.test(state) ? "ok" : "unknown";
  if (firewall === "ok" && /is blocked/i.test(await run(fw, ["--getappblocked", appPath()]))) firewall = "blocked";
  const route = await run("route", ["-n", "get", "default"]);
  const pm = await run("pmset", ["-g"]);
  const sleep = /^\s*sleep\s+(\d+)/m.exec(pm);
  const packet = iface ? await run("ipconfig", ["getpacket", iface]) : "";
  return {
    firewall, firewallFixable: false, networkName: null, networkCategory: null,
    dhcp: iface ? /yiaddr|server_identifier/.test(packet) : null, gateway: /gateway:\s*(\S+)/.exec(route)?.[1] ?? null,
    sleepMinutes: sleep ? Number(sleep[1]) : null,
  };
}

/** Does this PC answer the Wi-Fi's "who's there?" (lan-scan.ts answerDiscovery)? Asked on its own address. */
function answersDiscovery(host: string, ms = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = dgram.createSocket("udp4");
    const done = (ok: boolean) => { try { s.close(); } catch { /* closed */ } resolve(ok); };
    const t = setTimeout(() => done(false), ms);
    s.on("error", () => { clearTimeout(t); done(false); });
    s.on("message", (msg) => { try { if ((JSON.parse(msg.toString("utf8")) as { app?: string }).app === "billing-orders") { clearTimeout(t); done(true); } } catch { /* not ours */ } });
    s.bind(0, () => s.send(DISCOVER_ASK, DISCOVERY_PORT, host, () => {}));
  });
}

export async function probeHub(p: ProbeInput): Promise<void> {
  const lan = lanAddresses()[0] ?? null;
  const ifc = lan ? Object.entries(os.networkInterfaces()).find(([, l]) => l?.some((a) => a.address === lan.address)) : undefined;
  const iface = ifc?.[0] ?? null;
  const macAddr = ifc?.[1]?.find((a) => a.address === lan?.address)?.mac ?? null;
  const osPart = process.platform === "win32" ? await windows(lan?.address ?? null)
    : process.platform === "darwin" ? await mac(iface)
    : { firewall: "unknown" as const, firewallFixable: false, networkName: null, networkCategory: null, dhcp: null, gateway: null, sleepMinutes: null };
  const mine = new Set(lanAddresses().map((a) => a.address));
  let otherHubs: Array<{ name: string; address: string; port: number }> = [];
  if (p.sharing && p.business) {
    const found = (await discoverLan(1200)).filter((h) => !mine.has(h.address));
    const checked = await Promise.all(found.map(async (h) => ({ h, r: await checkHost(h, p.business) })));
    otherHubs = checked.filter((x) => x.r.ok && x.r.business === p.business).map((x) => ({ name: x.r.ok ? x.r.pc ?? "" : "", address: x.h.address, port: x.h.port }));
  }
  const status = {
    at: Date.now(), appVersion: app.getVersion(), platform: process.platform, ...osPart,
    iface, mac: macAddr && macAddr !== "00:00:00:00:00:00" ? macAddr.toUpperCase() : null,
    discovery: p.sharing && lan ? await answersDiscovery(lan.address) : null,
    otherHubs, lastBackupAt: p.lastBackupAt, backupDir: p.backupDir, sharing: p.sharing, port: p.sharing ? p.port : null,
  };
  writeFileSync(path.join(dataDir(), "hub-status.json"), JSON.stringify(status)); // read by the open company's app server
}

/** Windows: allow this app in from private networks. Windows asks the user for permission (UAC). */
export async function fixFirewall(): Promise<{ ok: boolean; error?: string }> {
  if (process.platform !== "win32") return { ok: false, error: "Only on Windows — on a Mac allow the app in System Settings › Network › Firewall." };
  const args = `advfirewall firewall add rule name="Quikpair ERP (shop Wi-Fi)" dir=in action=allow program="${appPath().replace(/"/g, "")}" enable=yes profile=private`;
  const out = await powershell(`try { $p = Start-Process -FilePath netsh -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList ${psq(args)}; Write-Output $p.ExitCode } catch { Write-Output 'cancelled' }`, 120_000);
  const r = out.trim();
  return r === "0" ? { ok: true } : { ok: false, error: r === "cancelled" ? "Windows didn't get permission — try again and click Yes." : `Windows couldn't add the rule (${r || "no answer"}).` };
}
