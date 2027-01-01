import { execFile, spawn } from "node:child_process";

/**
 * Bluetooth receipt / kitchen printers on a PC (kitchen-orders.md §3, "Bluetooth"). The page names the paired printer it
 * chose and hands over printer-ready bytes (ESC/POS, made by the server — the same bytes a network printer gets). No
 * native modules: a helper that is always on the computer does the work, so a printer that is off can never hang the
 * app — the helper is simply stopped.
 * - Windows: the printer's outgoing COM port, listed and written with PowerShell (.NET's SerialPort).
 * - Mac: the printer's own serial channel (RFCOMM), through osascript and Apple's IOBluetooth. Not /dev/cu.<name>: that
 *   port takes about 17 KB and reports no error while the printer was never reached (seen on macOS 26.5, 2026-12-30).
 * One print at a time: a Bluetooth printer takes one connection, and two tickets must not interleave.
 */
export type BtDevice = { id: string; name: string };
type Listed = { ok: true; devices: BtDevice[] } | { ok: false; error: string };

const PS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"];

// The outgoing Bluetooth COM ports, named after the paired device: a port's id holds the device's address
// (…&DC0D30A1B2C3_C00000000); incoming ports have 000000000000 there and are left out.
const LIST_WINDOWS = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$names = @{}
Get-CimInstance Win32_PnPEntity -Filter "PNPClass='Bluetooth'" | ForEach-Object { if ($_.PNPDeviceID -match 'DEV_([0-9A-F]{12})') { $names[$matches[1].ToUpper()] = $_.Name } }
$out = @()
Get-CimInstance Win32_PnPEntity -Filter "PNPClass='Ports'" | Where-Object { $_.PNPDeviceID -like 'BTHENUM*' } | ForEach-Object {
  if ($_.Name -match '\((COM\d+)\)') {
    $port = $matches[1]; $mac = ''
    if ($_.PNPDeviceID -match '&([0-9A-F]{12})_') { $mac = $matches[1].ToUpper() }
    if ($mac -and $mac -ne '000000000000') { $n = $names[$mac]; if (-not $n) { $n = 'Bluetooth device' }; $out += [pscustomobject]@{ id = $port; name = "$n ($port)" } }
  }
}
ConvertTo-Json -Compress -InputObject @($out)
`;

// One ticket to one COM port: the bytes come on stdin (base64), never on the command line. In pieces, so the 10 s limit
// is for each piece: a receipt drawn as a picture is 50-150 KB, which a slow printer takes longer than that to accept.
const writeWindows = (port: string, waitMs: number) => String.raw`
$ErrorActionPreference = 'Stop'
$b = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$p = New-Object System.IO.Ports.SerialPort '${port}', 9600
$p.WriteTimeout = 10000
try { $p.Open(); for ($i = 0; $i -lt $b.Length; $i += 1024) { $p.Write($b, $i, [Math]::Min(1024, $b.Length - $i)) }; Start-Sleep -Milliseconds ${waitMs} } finally { if ($p.IsOpen) { $p.Close() } }
`;

// Mac: the paired devices that could be a printer (not computers, phones, audio, watches, toys, health — as on Android).
const LIST_MAC = String.raw`
ObjC.import('IOBluetooth');
const out = [], all = $.IOBluetoothDevice.pairedDevices;
for (let i = 0; i < (all.isNil() ? 0 : all.count); i++) {
  const d = all.objectAtIndex(i);
  if (![1, 2, 4, 7, 8, 9].includes(Number(d.deviceClassMajor))) out.push({ id: ObjC.unwrap(d.addressString), name: ObjC.unwrap(d.name) || '' });
}
JSON.stringify(out);
`;

// Mac: one ticket to one printer: address and the wait before closing as arguments, the bytes (base64) on stdin.
// Prints {"ok":…,"step":…}; every write waits for the Bluetooth link, so "ok" means the printer took all of it.
const WRITE_MAC = String.raw`
ObjC.import('Foundation'); ObjC.import('IOBluetooth');
// opening a channel fails without a delegate; its messages aren't needed
ObjC.registerSubclass({ name: 'QPDelegate', superclass: 'NSObject', methods: { 'rfcommChannelOpenComplete:status:': { types: ['void', ['id', 'int']], implementation: function () {} } } });
function run(argv) {
  const wait = (s) => $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(s));
  const say = (ok, step) => JSON.stringify({ ok, step });
  const data = $.NSData.alloc.initWithBase64EncodedDataOptions($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, 1);
  if (data.isNil() || !Number(data.length)) return say(false, 'data');
  const d = $.IOBluetoothDevice.deviceWithAddressString(argv[0]);
  if (d.isNil() || !d.isPaired) return say(false, 'paired');
  if (!d.isConnected && (d.openConnectionWithPageTimeoutAuthenticationRequired($(), 0x3000, false) !== 0 || !d.isConnected)) return say(false, 'connect');
  // the serial service's channel can change between connections; a printer may list a second one (WeChat) on a higher number
  d.performSDPQuery(null); wait(2.5);
  const spp = $([$.IOBluetoothSDPUUID.uuid16(0x1101)]), found = [], all = d.services;
  for (let i = 0; i < (all.isNil() ? 0 : all.count); i++) {
    const v = all.objectAtIndex(i), n = $.NSMutableData.dataWithLength(1);
    if (!v.hasServiceFromArray(spp) || v.getRFCOMMChannelID(n.mutableBytes) !== 0) continue;
    const b = ObjC.unwrap(n.base64EncodedStringWithOptions(0)), abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    found.push(abc.indexOf(b[0]) * 4 + (abc.indexOf(b[1]) >> 4));
  }
  const ref = Ref();
  if (d.openRFCOMMChannelSyncWithChannelIDDelegate(ref, found.sort((a, b) => a - b)[0] || 1, $.QPDelegate.alloc.init) !== 0) { d.closeConnection; return say(false, 'channel'); }
  const c = ref[0], size = Math.max(64, Math.min(1024, Number(c.getMTU) || 127)), total = Number(data.length);
  let at = 0, e = 0;
  while (at < total && e === 0) { const n = Math.min(size, total - at); e = c.writeSyncLength(data.subdataWithRange($.NSMakeRange(at, n)).bytes, n); at += n; }
  wait(Number(argv[1]) / 1000);
  c.closeChannel; d.closeConnection; // free for another device
  return say(e === 0, 'write');
}
`;
const MAC_ID = /^[0-9a-f]{2}(-[0-9a-f]{2}){5}$/;

export async function listBluetooth(): Promise<Listed> {
  if (process.platform === "win32") {
    return new Promise((resolve) => {
      execFile("powershell.exe", [...PS, LIST_WINDOWS], { timeout: 20_000, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout) => {
        if (err) return resolve({ ok: false, error: "Could not read this PC's Bluetooth ports" });
        try {
          const rows = JSON.parse(stdout.trim() || "[]") as Array<{ id?: string; name?: string }> | { id?: string; name?: string };
          const list = (Array.isArray(rows) ? rows : [rows]).filter((r) => typeof r?.id === "string" && /^COM\d{1,3}$/.test(r.id))
            .map((r) => ({ id: r.id!, name: String(r.name ?? r.id).slice(0, 80) }));
          resolve({ ok: true, devices: list });
        } catch { resolve({ ok: false, error: "Could not read this PC's Bluetooth ports" }); }
      });
    });
  }
  if (process.platform === "darwin") {
    return new Promise((resolve) => {
      execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", LIST_MAC], { timeout: 20_000, maxBuffer: 1 << 20 }, (err, stdout) => {
        const failed = { ok: false as const, error: "Could not read this Mac's Bluetooth printers. Allow Bluetooth for this app in System Settings › Privacy & Security." };
        if (err) return resolve(failed);
        try {
          const rows = JSON.parse(stdout.trim() || "[]") as Array<{ id?: string; name?: string }>;
          resolve({ ok: true, devices: rows.filter((r) => typeof r?.id === "string" && MAC_ID.test(r.id)).map((r) => ({ id: r.id!, name: String(r.name || r.id).slice(0, 80) })) });
        } catch { resolve(failed); }
      });
    });
  }
  return { ok: false, error: "Bluetooth printing isn't available on this computer" };
}

let queue: Promise<unknown> = Promise.resolve();

/** Send one ticket to a port from listBluetooth(). Prints are queued: one at a time. */
export function writeBluetooth(port: string, base64: string): Promise<{ ok: boolean; error?: string }> {
  const run = () => writeNow(port, base64);
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}

async function writeNow(port: string, base64: string): Promise<{ ok: boolean; error?: string }> {
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length) return { ok: false, error: "Nothing to print" };
  // closing at once can cut the end of the ticket off on some printers: let it take the last bytes
  const waitMs = Math.min(1500, 150 + Math.round(bytes.length / 8));
  const limitMs = 30_000 + Math.round(bytes.length / 4); // at least 4 KB a second once connected
  const cant = `Can't reach the printer${process.platform === "win32" ? ` on ${port}` : ""} — is it on, with paper, and paired with this computer?`;
  if (process.platform === "win32") {
    if (!/^COM\d{1,3}$/.test(port)) return { ok: false, error: "That isn't a Bluetooth printer port — choose it again" };
    return new Promise((resolve) => {
      const ps = spawn("powershell.exe", [...PS, writeWindows(port, waitMs)], { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
      let err = "";
      const timer = setTimeout(() => { ps.kill(); resolve({ ok: false, error: cant }); }, limitMs);
      ps.stderr.on("data", (d: Buffer) => { err += d.toString(); });
      ps.on("error", () => { clearTimeout(timer); resolve({ ok: false, error: "Could not start the printing helper (PowerShell)" }); });
      ps.on("exit", (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve({ ok: true });
        resolve({ ok: false, error: /does not exist|not found/i.test(err) ? `${port} is gone — pair the printer again, then choose it again` : /denied|in use/i.test(err) ? `${port} is in use by another program` : cant });
      });
      ps.stdin.end(base64);
    });
  }
  if (process.platform === "darwin") {
    if (!MAC_ID.test(port)) return { ok: false, error: "Choose the Bluetooth printer again (Use on this device)" }; // also a /dev/cu name saved by an older version
    return new Promise((resolve) => {
      const js = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", WRITE_MAC, port, String(waitMs)], { stdio: ["pipe", "pipe", "ignore"] });
      let out = "";
      const timer = setTimeout(() => { js.kill("SIGKILL"); resolve({ ok: false, error: cant }); }, limitMs);
      js.stdout.on("data", (d: Buffer) => { out += d.toString(); });
      js.stdin.on("error", () => {}); // it stopped before reading everything: the exit says why
      js.on("error", () => { clearTimeout(timer); resolve({ ok: false, error: "Could not start the printing helper (osascript)" }); });
      js.on("close", () => {
        clearTimeout(timer);
        let r: { ok?: boolean; step?: string } = {};
        try { r = JSON.parse(out.trim()) as typeof r; } catch { /* no answer */ }
        if (r.ok === true) return resolve({ ok: true });
        resolve({ ok: false, error: r.step === "paired" ? "That printer is no longer paired with this Mac — pair it again, then choose it again" : cant });
      });
      js.stdin.end(base64);
    });
  }
  return { ok: false, error: "Bluetooth printing isn't available on this computer" };
}
