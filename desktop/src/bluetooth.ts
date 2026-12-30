import { execFile, spawn } from "node:child_process";
import fs from "node:fs";

/**
 * Bluetooth receipt / kitchen printers on a PC (kitchen-orders.md §3, "Bluetooth"). A thermal printer paired in the
 * computer's Bluetooth settings gets a serial port (Windows: an outgoing COM port; a Mac: /dev/cu.<name>); the page
 * names the port it chose for a printer and hands over printer-ready bytes (ESC/POS, made by the server — the same
 * bytes a network printer gets). No native modules: Windows lists and writes the port with PowerShell (always there,
 * .NET's SerialPort), so a printer that is off can never hang the app — the PowerShell is simply stopped. One print at a
 * time: a Bluetooth printer takes one connection, and two tickets must not interleave.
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
    try {
      const skip = /Bluetooth-Incoming-Port|debug-console|wlan-debug|usbserial|usbmodem/i;
      const devices = fs.readdirSync("/dev").filter((f) => f.startsWith("cu.") && !skip.test(f)).map((f) => ({ id: `/dev/${f}`, name: f.slice(3) }));
      return { ok: true, devices };
    } catch { return { ok: false, error: "Could not read this Mac's Bluetooth ports" }; }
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
  const cant = `Can't reach the printer on ${port} — is it on, with paper, and paired with this computer?`;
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
    if (!/^\/dev\/cu\.[\w.-]+$/.test(port)) return { ok: false, error: "That isn't a Bluetooth printer port — choose it again" };
    const timeout = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("timeout")), ms))]);
    let fh: fs.promises.FileHandle | null = null;
    try {
      fh = await timeout(fs.promises.open(port, fs.constants.O_WRONLY | fs.constants.O_NOCTTY | fs.constants.O_NONBLOCK), 15_000);
      // the port doesn't block: it takes what fits, and says EAGAIN while the printer catches up
      const until = Date.now() + limitMs;
      for (let at = 0; at < bytes.length;) {
        if (Date.now() > until) throw new Error("timeout");
        const n = await timeout(fh.write(bytes, at, Math.min(1024, bytes.length - at)), 10_000)
          .then((r) => r.bytesWritten, (e: NodeJS.ErrnoException) => { if (e.code === "EAGAIN") return 0; throw e; });
        at += n;
        if (!n) await new Promise((r) => setTimeout(r, 20));
      }
      await new Promise((r) => setTimeout(r, waitMs));
      return { ok: true };
    } catch { return { ok: false, error: cant }; } finally { await fh?.close().catch(() => {}); }
  }
  return { ok: false, error: "Bluetooth printing isn't available on this computer" };
}
